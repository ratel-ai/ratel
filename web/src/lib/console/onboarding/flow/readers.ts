import { composition } from "@/lib/composition/ports";
import { resolvePlan } from "@/lib/console/onboarding/plan/resolve";
import { statusOrder } from "@/lib/console/onboarding/plan/setup";
import { type SampleCardState, sampleSeams } from "@/lib/console/onboarding/sample-seams";
import { REPOSITORY_DETECT_JOB } from "@/lib/jobs/kinds";
import { findInFlightJob } from "@/lib/jobs/queries";
import { featureEnabled } from "@/lib/platform/experimental-features";
import { secretBoxConfigured } from "@/lib/platform/secret-box";
import { countAlertRules } from "@/lib/views/alerts/store";
import { countDashboards } from "@/lib/views/dashboards/store";
import { ownDataArrived } from "@/lib/views/home/first-data";
import { listRepositoryLinks } from "@/lib/views/repositories/store";
import { gitHubAppReady } from "@/lib/views/repositories/wiring";
import { slackAppStatus } from "@/lib/views/slack/app";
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
  type OnboardingStepId,
  type StepFact,
  sampleFact,
  sandboxFact,
} from "./steps";

/** The switch that hides steps: `evals` hides sandbox and evals. */
export type StepSwitch = "evals";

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
  /**
   * Whether the step can be done in the flow on this install: the GitHub App exists, the Slack
   * app is configured. Where it is not, the step is hidden while it is to do: its only way on
   * would lead out of the flow, to an admin's setup page.
   */
  githubReady(): Promise<boolean>;
  slackReady(organizationId: string): Promise<boolean>;
  /** A first event, span or SDK event arrived that is not the console's test trace (`ownDataArrived`). */
  firstData(projectId: string): Promise<boolean>;
  /** The edition's `backfillState`; absent in the open-source edition. */
  backfill?: (projectId: string) => Promise<StepFact | null>;
  /** The proposal card of the organization's sample project (`sample-seams.ts`); null: none. */
  sampleCard(organizationId: string): Promise<SampleCardState>;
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
  githubReady: () => gitHubAppReady(),
  slackReady: async (organizationId) => {
    if (!secretBoxConfigured()) return false;
    const app = await slackAppStatus(organizationId);
    return app.kind === "edition" ? app.available : app.clientId !== null;
  },
  firstData: (projectId) => ownDataArrived(projectId),
  ...(composition.backfillState ? { backfill: composition.backfillState } : {}),
  sampleCard: async (organizationId) => (await sampleSeams.cardState?.(organizationId)) ?? null,
  scorers: (projectId) => countOwnScorers(projectId),
  alerts: (projectId) => countAlertRules(projectId),
  dashboards: (projectId) => countDashboards(projectId),
  sandboxVersionStatuses: (projectId) => sandboxVersionStatuses(projectId),
  experimentStates: (projectId) => experimentStates(projectId),
  skipped: (projectId) => listSkippedSteps(projectId),
});

const some = (n: number): StepFact => (n > 0 ? "done" : "todo");

/** A step to do that this install cannot do in the flow is hidden; one done or running stays. */
const doable = (fact: StepFact, ready: boolean): StepFact | undefined =>
  fact === "todo" && !ready ? undefined : fact;

/** What the project's data says of each step; a hidden step has no fact. Reads run together. */
export async function readOnboardingFacts(
  project: { id: string; organizationId: string },
  deps: OnboardingReadDeps,
): Promise<OnboardingFacts> {
  const id = project.id;
  const evalsOn = await deps.switchOn("evals", {
    organizationId: project.organizationId,
    projectId: id,
  });
  const [cards, slack, backfill, sample, sandbox, evals] = await Promise.all([
    readCardFacts(project, deps),
    Promise.all([
      deps.slackInstalled(project.organizationId),
      deps.slackReady(project.organizationId),
    ]).then(([on, ready]) => doable(on ? "done" : "todo", ready)),
    deps.backfill ? deps.backfill(id).then((fact) => fact ?? undefined) : undefined,
    deps.sampleCard(project.organizationId).then(sampleFact),
    evalsOn ? deps.sandboxVersionStatuses(id).then(sandboxFact) : undefined,
    evalsOn ? deps.experimentStates(id).then(evalsFact) : undefined,
  ]);
  return { ...cards, slack, backfill, sample, sandbox, evals };
}

/** The steps that the setup cards settle (`plan/core.ts`, `STEPS_OF_CARD`), and no other read. */
export async function readCardFacts(
  project: { id: string; organizationId: string },
  deps: OnboardingReadDeps,
): Promise<OnboardingFacts> {
  const id = project.id;
  const [github, traces, scorer, alert, dashboards] = await Promise.all([
    Promise.all([
      deps.linkedRepositories(id),
      deps.codeAgents(id),
      deps.detecting(id),
      deps.githubReady(),
    ]).then(([linkedRepositories, codeAgents, detecting, ready]) =>
      doable(githubFact({ linkedRepositories, codeAgents, detecting }), ready),
    ),
    deps.firstData(id).then((arrived): StepFact => (arrived ? "done" : "todo")),
    deps.scorers(id).then(some),
    deps.alerts(id).then(some),
    deps.dashboards(id).then(some),
  ]);
  // A project exists: its name step is done.
  return { name: "done", github, traces, scorer, alert, dashboards };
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
  return deriveFlow(facts, new Set(skipped.filter(isOnboardingStep)), coreOrder());
}

/** The steps in the order of the plan of this deployment; a card it leaves out has none. */
function coreOrder(): OnboardingStepId[] {
  return statusOrder(resolvePlan(composition.onboardingPlan).plan).filter(isOnboardingStep);
}

/**
 * The flow on the naming page, before the project exists: every step to do, the name next. The
 * steps the organization's switches hide and the edition's missing backfill port are left out,
 * as they will be once the project exists. The switches are decided for the organization only,
 * as the steps page decides them: one on for the person alone would count steps here that the
 * project then hides. The sample step counts when the organization has a sample card, or will
 * get its sample project now (`sampleComing`: an organization with no project yet).
 */
export async function readNamingFlow(
  organization: { organizationId: string; sampleComing?: boolean },
  deps: Pick<
    OnboardingReadDeps,
    "switchOn" | "backfill" | "sampleCard" | "githubReady" | "slackReady"
  > = defaultOnboardingReadDeps(),
): Promise<OnboardingFlow> {
  const subject = { organizationId: organization.organizationId };
  const [evalsOn, sampleCard, githubReady, slackReady] = await Promise.all([
    deps.switchOn("evals", subject),
    organization.sampleComing ? "open" : deps.sampleCard(organization.organizationId),
    deps.githubReady(),
    deps.slackReady(organization.organizationId),
  ]);
  const todo = (shown: boolean): StepFact | undefined => (shown ? "todo" : undefined);
  return deriveFlow(
    {
      name: "todo",
      github: todo(githubReady),
      slack: todo(slackReady),
      traces: "todo",
      backfill: todo(deps.backfill !== undefined),
      sample: todo(sampleCard !== null),
      scorer: "todo",
      alert: "todo",
      dashboards: "todo",
      sandbox: todo(evalsOn),
      evals: todo(evalsOn),
    },
    new Set(),
  );
}
