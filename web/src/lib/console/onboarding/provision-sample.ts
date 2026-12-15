import { composition } from "@/lib/composition/ports";
import { claimSampleProjectSeeding, recordSampleProject } from "@/lib/console/onboarding/queries";
import { sampleSeams } from "@/lib/console/onboarding/sample-seams";
import { seedSiteCopilot } from "@/lib/console/seed/site-copilot-seed";
import { scheduleProjectDrains } from "@/lib/jobs/route-helpers";
import { getLogger } from "@/lib/platform/logger";
import type { Organization } from "@/lib/platform/organizations";
import { listProjectsForOrganization } from "@/lib/platform/projects/queries";
import { reportServerException, trackProductEvent } from "@/lib/platform/telemetry";

/**
 * Give an empty organization its sample project, once.
 *
 * Not behind a feature flag. A sample project is a one-time welcome, not a
 * surface anybody keeps looking at, so there is nothing to roll out gradually
 * and nothing to measure a percentage of. The two conditions below already do
 * the job a flag would: they make the blast radius "accounts with nothing in
 * them", which is the population this is for, and nobody else.
 *
 * Two conditions, and both matter:
 *
 *   1. The organization has no projects at all. This is what stops the first
 *      deploy from dropping an unrequested project into an established account
 *      that is busy using the product. Checked first here, because the console
 *      scope has already loaded the list: an organization with projects never
 *      reaches the table.
 *   2. The organization has never been seeded (no `sample_project_seeds` row).
 *      This is what stops a deleted sample project coming back: the mark lives
 *      on the organization, not on the project row. Owned (ADR-0004): upstream
 *      keeps it as a column of the organizations table, which identity owns
 *      here, so it is a public table keyed on the organization id instead.
 *
 * Why inline rather than a background job: there is no job runner on this path,
 * and the whole point of the sample project is that it is *already there* when
 * the first page renders. A queued seed would show the empty console this
 * exists to prevent, then quietly fill in behind the reader. The readings that
 * follow (the turn ledger, Agent health) do run as jobs: a few drains are
 * scheduled after the response, one after the other (`SAMPLE_DRAIN_ROUNDS`).
 *
 * Never inside an admin support session: the organization is a customer's, and an operator's
 * visit must not spend its one-time seed. Upstream's support context returns before seeding
 * (`auth-user.ts`), for a session it resolved or one it refuses; a stale marker it ignores, so
 * this asks `actingAs`, not the stricter write guard.
 *
 * The project agent's side (its cards, a chat and its memory, `lib/agents/demo`) is written right
 * after the traces, through a seam the agents fill: the Overview's Needs you then has something
 * to decide, and the onboarding's sample step has its proposal card. A sample without them is
 * still a sample, so a failure there is reported and the seed stands.
 *
 * Failure is contained on purpose. Seeding is a nicety layered on top of
 * sign-in, so a broken seed must never stop somebody getting into their
 * account: the error is logged, reported, and swallowed. The mark is
 * claimed *before* the seed runs, so a seed that fails stays failed rather than
 * re-running on every subsequent request.
 */

const logger = getLogger("onboarding/provision-sample");

/**
 * The inline sample is a shorter plan than the full demo: a thousand and a half turns take
 * about twenty-five seconds through the traces route, which is too long for a first render;
 * four hundred take a few seconds and still give every page something to read over the thirty
 * days. `pnpm --filter @ratel/platform seed` and the compose demo profile write the full plan.
 */
export const SAMPLE_PROJECT_TURNS = 400;

/**
 * The sample's pages fill in rounds of jobs: the turns, then the Agent health reading the turn
 * build queues, then what reads the reading (its fixes come with it). A drain takes only the jobs
 * queued before it started, so the sample gets a few, one after the other: its first reading, and
 * the fix the onboarding's sample step shows, are there seconds after the seed instead of at the
 * next scheduled drain.
 */
export const SAMPLE_DRAIN_ROUNDS = 3;

export interface EnsureSampleProjectContext {
  organization: Organization;
  /** The session user's stable id, so the analytics event attributes to a person. */
  externalId: string;
}

export interface EnsureSampleProjectDeps {
  /** Whether this request is an admin support session (`SessionPort.actingAs`). */
  inSupportSession: () => Promise<boolean>;
  listProjects: (organizationId: string) => Promise<readonly { id: string }[]>;
  claim: (organizationId: string, at: Date) => Promise<boolean>;
  seed: (organizationId: string) => Promise<{
    projectId: string;
    projectSlug: string;
    skills: number;
    traces: number;
  }>;
  record: (organizationId: string, projectId: string) => Promise<void>;
  /** The project agent's demo rows; absent while the agents have not filled the seam. */
  seedAgent?: (input: { projectId: string; organizationId: string }) => Promise<void>;
  scheduleDrain: (projectId: string) => void;
  track: typeof trackProductEvent;
  reportException: typeof reportServerException;
  now: () => number;
}

const defaultDeps: EnsureSampleProjectDeps = {
  inSupportSession: async () => (await composition.session.actingAs()) !== null,
  listProjects: listProjectsForOrganization,
  claim: claimSampleProjectSeeding,
  seed: (organizationId) => seedSiteCopilot({ organizationId, turns: SAMPLE_PROJECT_TURNS }),
  record: recordSampleProject,
  // Read when called: the seam is filled when the agents' module loads.
  seedAgent: (input) => sampleSeams.seedAgent?.(input) ?? Promise.resolve(),
  scheduleDrain: (projectId) => scheduleProjectDrains(projectId, SAMPLE_DRAIN_ROUNDS),
  track: trackProductEvent,
  reportException: reportServerException,
  now: () => Date.now(),
};

/** Returns the seeded project id, or null when nothing was seeded. */
export async function ensureSampleProject(
  { organization, externalId }: EnsureSampleProjectContext,
  deps: EnsureSampleProjectDeps = defaultDeps,
): Promise<string | null> {
  let claimed = false;
  try {
    if (await deps.inSupportSession()) return null;
    const existing = await deps.listProjects(organization.id);
    if (existing.length > 0) return null;

    claimed = await deps.claim(organization.id, new Date(deps.now()));
    if (!claimed) return null;

    const startedAt = deps.now();
    const result = await deps.seed(organization.id);
    const durationMs = deps.now() - startedAt;
    await deps.record(organization.id, result.projectId);
    await seedAgentRows(organization.id, result.projectId, deps);
    deps.scheduleDrain(result.projectId);

    logger.info(
      {
        orgId: organization.id,
        projectId: result.projectId,
        skills: result.skills,
        traces: result.traces,
        durationMs,
      },
      "sample project seeded",
    );
    await deps.track(
      "demo_project_seeded",
      { externalId, orgId: organization.id, projectId: result.projectId },
      {
        project_slug: result.projectSlug,
        skills: result.skills,
        runs: result.traces,
        traces: result.traces,
        duration_ms: durationMs,
      },
    );
    return result.projectId;
  } catch (error) {
    logger.error({ err: error, orgId: organization.id, claimed }, "sample project seeding failed");
    deps.reportException(error, `organization:${organization.id}`, {
      operation: "demo_project_seed",
      organization_id: organization.id,
    });
    await deps.track(
      "demo_project_seed_failed",
      { externalId, orgId: organization.id },
      { reason: error instanceof Error ? error.message : "unknown" },
    );
    return null;
  }
}

/** The agent's rows of the sample: a failure leaves the sample without them, and is reported. */
async function seedAgentRows(
  organizationId: string,
  projectId: string,
  deps: EnsureSampleProjectDeps,
): Promise<void> {
  if (!deps.seedAgent) return;
  try {
    await deps.seedAgent({ projectId, organizationId });
  } catch (error) {
    logger.error({ err: error, orgId: organizationId, projectId }, "sample agent rows failed");
    deps.reportException(error, `organization:${organizationId}`, {
      operation: "demo_project_agent_seed",
      organization_id: organizationId,
    });
  }
}
