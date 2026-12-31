import { eq } from "drizzle-orm";
import { cache } from "react";
import type { AgentAccessDeps, AgentSubject } from "@/lib/agents/threads/actions";
import { composition } from "@/lib/composition/ports";
import { listSkippedSteps, setStepsSkipped } from "@/lib/console/onboarding/flow/queries";
import { defaultOnboardingReadDeps, readCardFacts } from "@/lib/console/onboarding/flow/readers";
import { firstRunWords } from "@/lib/console/onboarding/plan/first-run";
import { SETUP_COMPLETE } from "@/lib/console/onboarding/plan/marks";
import {
  readBefore,
  readSetup,
  type Setup,
  type SetupDeps,
  type SetupInput,
  skippableSteps,
} from "@/lib/console/onboarding/plan/setup";
import { shippedFixResult } from "@/lib/console/onboarding/plan/shipped-fix";
import type { OnboardingCardWords, OnboardingShippedFix } from "@/lib/contracts/onboarding-plan";
import type { OrgRole } from "@/lib/contracts/session";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { getOrganizationById } from "@/lib/platform/organizations";
import { projects } from "@/lib/platform/projects/schema";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { reportServerException } from "@/lib/platform/telemetry";
import { loadFixes } from "@/lib/views/fixes/load";
import type { FixMeasured } from "@/lib/views/fixes/session-effect";
import type { CardEvidenceData } from "@/lib/views/home/card-evidence";
import { firstOwnTraceId, ownDataArrived } from "@/lib/views/home/first-data";
import { loadShipments } from "@/lib/views/lineage/shipments";
import { gitHubAppReady } from "@/lib/views/repositories/wiring";
import { cacheUsageOffer } from "./cache-usage";
import { readCardEvidence } from "./evidence";
import { cardEvidenceReads } from "./evidence-reads";
import { githubDismissed, type SetupCards, setupCards } from "./setup";
import type { ApproverLookup } from "./wiring";

/** The setup of a project on this install: its database, its GitHub App and its edition. */

const logger = getLogger("onboarding/setup");

/**
 * The setup of a project for one person, or for an API key (`member` null). Null when the project
 * is gone. The caller checked that they may read the project.
 */
export function readProjectSetup(input: {
  projectId: string;
  organizationId: string;
  member: SetupInput["member"];
  restricted: boolean;
}): Promise<Setup | null> {
  const { projectId, organizationId, member, restricted } = input;
  return readOnce(
    projectId,
    organizationId,
    member?.externalId ?? null,
    member?.role ?? "admin",
    restricted,
  );
}

/** One read for a request: the list of cards, the page and the tour each ask for it. */
const readOnce = cache(
  (
    projectId: string,
    organizationId: string,
    externalId: string | null,
    role: OrgRole,
    restricted: boolean,
  ) =>
    readSetupOf({
      projectId,
      organizationId,
      member: externalId === null ? null : { externalId, role },
      restricted,
    }),
);

async function readSetupOf(input: Parameters<typeof readProjectSetup>[0]): Promise<Setup | null> {
  const [[project], organization] = await Promise.all([
    getDb()
      .select({
        id: projects.id,
        name: projects.name,
        createdAt: projects.createdAt,
        isDemo: projects.isDemo,
      })
      .from(projects)
      .where(eq(projects.id, input.projectId)),
    getOrganizationById(input.organizationId),
  ]);
  if (!project || !organization) return null;
  return readSetup(
    {
      project,
      organization,
      member: input.member,
      restricted: input.restricted,
    },
    liveSetupDeps(),
  );
}

/** The step to show before the project exists (`/onboarding`). */
export function readBeforeProject(
  input: Pick<SetupInput, "organization" | "member">,
  passed: readonly string[],
) {
  return readBefore(input, passed, liveSetupDeps());
}

/** Ratel's own cards of a member's list: for the card actions, the Overview and `get_overview`. */
export function memberSetupCards(
  rights: ApproverLookup,
  restricted: AgentAccessDeps["isRestricted"],
): SetupCards {
  return setupCards(getDb(), {
    rights,
    restricted,
    appReady: gitHubAppReady,
    offers: [cacheUsageOffer(getDb(), { rights, restricted, now: () => new Date() })],
    steps: () => ["github", "traces", "first_run", "watch", ...editionSteps()],
    skipSteps: (projectId, steps) => setStepsSkipped(projectId, steps, true),
    setup: async (subject) => {
      const [known, isRestricted] = await Promise.all([rights(subject), restricted()]);
      if (!known) return null;
      return loadOrFallback({
        operation: "onboarding_setup",
        distinctId: `project:${subject.projectId}`,
        fallback: null,
        load: () =>
          readProjectSetup({
            projectId: subject.projectId,
            organizationId: subject.organizationId,
            member: memberOf(subject, known),
            restricted: isRestricted,
          }),
      });
    },
  });
}

/** The project's first run, as its card and its evidence show it; null when it cannot be read. */
export const readFirstRun = cache(
  async (projectId: string): Promise<Extract<CardEvidenceData, { kind: "run" }> | null> => {
    const traceId = await firstOwnTraceId(projectId);
    if (!traceId) return null;
    const data = await readCardEvidence(
      projectId,
      {
        status: "open",
        kind: "notification",
        why: null,
        evidence: [],
        action: null,
        visual: [{ type: "traces", traceIds: [traceId] }],
      },
      cardEvidenceReads,
    );
    return data?.kind === "run" ? data : null;
  },
);

function memberOf(
  subject: AgentSubject,
  rights: NonNullable<Awaited<ReturnType<ApproverLookup>>>,
): SetupInput["member"] {
  if (rights.kind !== "member") return null;
  const role: OrgRole = rights.role === "admin" ? "admin" : "member";
  return { externalId: subject.actor, role };
}

const editionSteps = () => skippableSteps(composition.onboardingPlan).filter(isEditionStep);
const isEditionStep = (id: string) => Boolean(composition.onboardingPlan?.steps?.[id]);

const reported = new Set<string>();

function liveSetupDeps(): SetupDeps {
  return {
    ...(composition.onboardingPlan ? { port: composition.onboardingPlan } : {}),
    facts: (project) => readCardFacts(project, defaultOnboardingReadDeps()),
    skipped: (projectId) => listSkippedSteps(projectId),
    hasRun: (projectId) => arrived(projectId),
    firstRunWords: (projectId) => wordsOfFirstRun(projectId),
    githubDismissed: (organizationId, externalId) =>
      githubDismissed(getDb(), organizationId, externalId),
    lastShippedFix,
    complete: (projectId) => setStepsSkipped(projectId, [SETUP_COMPLETE], true),
    report: (problem) => {
      logger.error({ problem }, "onboarding_plan_problem");
      // Each read finds it again: one report of each problem for a process is enough.
      if (reported.has(problem)) return;
      reported.add(problem);
      reportServerException(new Error(problem), "system:onboarding", {
        operation: "onboarding_plan",
      });
    },
    now: () => new Date(),
  };
}

/** One read for the setup and its facts. */
const arrived = cache(ownDataArrived);

async function wordsOfFirstRun(projectId: string): Promise<OnboardingCardWords | null> {
  const run = await loadOrFallback({
    operation: "onboarding_first_run",
    distinctId: `project:${projectId}`,
    fallback: null,
    load: () => readFirstRun(projectId),
  });
  return run && firstRunWords(run);
}

async function lastShippedFix(projectId: string): Promise<OnboardingShippedFix | null> {
  const [last] = await loadShipments(projectId);
  if (!last) return null;
  const id = last.source?.id ?? last.ref.id;
  return {
    id,
    title: last.source?.label ?? last.title,
    shippedAt: last.shippedAt,
    ...shippedFixResult(await measuredFix(projectId, id).catch(() => null)),
  };
}

/** What a shipped fix changed, as the Fixes page reads it. */
async function measuredFix(projectId: string, fixId: string): Promise<FixMeasured | null> {
  const [project] = await getDb()
    .select({ organizationId: projects.organizationId })
    .from(projects)
    .where(eq(projects.id, projectId));
  const organization = project && (await getOrganizationById(project.organizationId));
  if (!organization) return null;
  const { measured = [] } = await loadFixes({ projectId, organization, topics: false });
  const fix = measured.find(({ id, aliases }) => id === fixId || aliases.includes(fixId));
  return fix && "measured" in fix.detail ? (fix.detail.measured ?? null) : null;
}
