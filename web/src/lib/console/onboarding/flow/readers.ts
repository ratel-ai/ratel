import { composition } from "@/lib/composition/ports";
import { REPOSITORY_DETECT_JOB } from "@/lib/jobs/kinds";
import { findInFlightJob } from "@/lib/jobs/queries";
import { featureEnabled } from "@/lib/platform/experimental-features";
import { countAlertRules } from "@/lib/views/alerts/store";
import { countDashboards } from "@/lib/views/dashboards/store";
import { readFirstData } from "@/lib/views/home/first-data";
import { listRepositoryLinks } from "@/lib/views/repositories/store";
import { getSlackConnection } from "@/lib/views/slack/store";
import {
  countCodeAgents,
  countOwnScorers,
  experimentStates,
  listSkippedSteps,
  sandboxVersionStatuses,
} from "./queries";
import {
  deriveFlow,
  evalsFact,
  githubFact,
  isOnboardingStep,
  type OnboardingFacts,
  type OnboardingFlow,
  type StepFact,
  sandboxFact,
} from "./steps";

/** The switches that hide steps: `githubRepositories` the github step, `evals` sandbox and evals. */
export type StepSwitch = "githubRepositories" | "evals";

/** What the flow reads. Each read is of data that exists for its own feature. */
export type OnboardingReadDeps = {
  switchOn(
    flag: StepSwitch,
    subject: { organizationId: string; projectId?: string; actor?: string },
  ): Promise<boolean>;
  linkedRepositories(projectId: string): Promise<number>;
  codeAgents(projectId: string): Promise<number>;
  /** A detection of code agents is queued or running. */
  detecting(projectId: string): Promise<boolean>;
  /** The organization's Slack app is installed and its token still works. */
  slackInstalled(organizationId: string): Promise<boolean>;
  /** The first event, span or SDK event arrived (the setup guide's `readFirstData`). */
  firstData(projectId: string): Promise<boolean>;
  /** The edition's `backfillState`; absent in the open-source edition. */
  backfill?: (projectId: string) => Promise<StepFact | null>;
  scorers(projectId: string): Promise<number>;
  alerts(projectId: string): Promise<number>;
  dashboards(projectId: string): Promise<number>;
  sandboxVersionStatuses(projectId: string): Promise<string[]>;
  experimentStates(projectId: string): Promise<string[]>;
  skipped(projectId: string): Promise<string[]>;
};

/** The real reads, the edition's backfill port read when asked. */
export const defaultOnboardingReadDeps = (): OnboardingReadDeps => ({
  switchOn: (flag, subject) => featureEnabled(flag, subject),
  linkedRepositories: async (projectId) => (await listRepositoryLinks(projectId)).length,
  codeAgents: (projectId) => countCodeAgents(projectId),
  detecting: async (projectId) =>
    (await findInFlightJob(projectId, REPOSITORY_DETECT_JOB)) !== null,
  slackInstalled: async (organizationId) => {
    const connection = await getSlackConnection(organizationId);
    return connection !== null && !connection.lost;
  },
  firstData: async (projectId) => (await readFirstData(projectId)).arrived,
  ...(composition.backfillState ? { backfill: composition.backfillState } : {}),
  scorers: (projectId) => countOwnScorers(projectId),
  alerts: (projectId) => countAlertRules(projectId),
  dashboards: (projectId) => countDashboards(projectId),
  sandboxVersionStatuses: (projectId) => sandboxVersionStatuses(projectId),
  experimentStates: (projectId) => experimentStates(projectId),
  skipped: (projectId) => listSkippedSteps(projectId),
});

const some = (n: number): StepFact => (n > 0 ? "done" : "todo");

/** What the project's data says of each step; a hidden step has no fact. Reads run together. */
export async function readOnboardingFacts(
  project: { id: string; organizationId: string },
  deps: OnboardingReadDeps,
): Promise<OnboardingFacts> {
  const id = project.id;
  const subject = { organizationId: project.organizationId, projectId: id };
  const [repositoriesOn, evalsOn] = await Promise.all([
    deps.switchOn("githubRepositories", subject),
    deps.switchOn("evals", subject),
  ]);
  const [github, slack, traces, backfill, scorer, alert, dashboards, sandbox, evals] =
    await Promise.all([
      repositoriesOn
        ? Promise.all([deps.linkedRepositories(id), deps.codeAgents(id), deps.detecting(id)]).then(
            ([linkedRepositories, codeAgents, detecting]) =>
              githubFact({ linkedRepositories, codeAgents, detecting }),
          )
        : undefined,
      deps.slackInstalled(project.organizationId).then((on): StepFact => (on ? "done" : "todo")),
      deps.firstData(id).then((arrived): StepFact => (arrived ? "done" : "todo")),
      deps.backfill ? deps.backfill(id).then((fact) => fact ?? undefined) : undefined,
      deps.scorers(id).then(some),
      deps.alerts(id).then(some),
      deps.dashboards(id).then(some),
      evalsOn ? deps.sandboxVersionStatuses(id).then(sandboxFact) : undefined,
      evalsOn ? deps.experimentStates(id).then(evalsFact) : undefined,
    ]);
  return {
    // A project exists: its name step is done.
    name: "done",
    github,
    slack,
    traces,
    backfill,
    scorer,
    alert,
    dashboards,
    sandbox,
    evals,
  };
}

/** The flow of one project: its facts and its skips. */
export async function readOnboardingFlow(
  project: { id: string; organizationId: string },
  deps: OnboardingReadDeps = defaultOnboardingReadDeps(),
): Promise<OnboardingFlow> {
  const [facts, skipped] = await Promise.all([
    readOnboardingFacts(project, deps),
    deps.skipped(project.id),
  ]);
  return deriveFlow(facts, new Set(skipped.filter(isOnboardingStep)));
}

/**
 * The flow on the naming page, before the project exists: every step to do, the name next. The
 * steps the organization's switches hide and the edition's missing backfill port are left out,
 * as they will be once the project exists. The switches are decided for the organization only,
 * as the steps page decides them: one on for the person alone would count steps here that the
 * project then hides.
 */
export async function readNamingFlow(
  organization: { organizationId: string },
  deps: Pick<OnboardingReadDeps, "switchOn" | "backfill"> = defaultOnboardingReadDeps(),
): Promise<OnboardingFlow> {
  const subject = { organizationId: organization.organizationId };
  const [repositoriesOn, evalsOn] = await Promise.all([
    deps.switchOn("githubRepositories", subject),
    deps.switchOn("evals", subject),
  ]);
  const todo = (shown: boolean): StepFact | undefined => (shown ? "todo" : undefined);
  return deriveFlow(
    {
      name: "todo",
      github: todo(repositoriesOn),
      slack: "todo",
      traces: "todo",
      backfill: todo(deps.backfill !== undefined),
      scorer: "todo",
      alert: "todo",
      dashboards: "todo",
      sandbox: todo(evalsOn),
      evals: todo(evalsOn),
    },
    new Set(),
  );
}
