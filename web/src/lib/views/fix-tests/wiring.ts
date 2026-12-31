import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { usageLimits } from "@/lib/platform/usage-limits";
import { experimentDeps } from "@/lib/views/evals/experiment-deps";
import { queueFixRequestsReconcile } from "@/lib/views/fix-requests/queue";
import { configReadsOf, sandboxRunsToday } from "@/lib/views/sandboxes";
import { contentOptIn } from "@/lib/views/session-replay/runs";
import type { TestFixDeps } from "./actions";
import type { ExampleDeps } from "./example";
import { type FactsDeps, fixTestFacts, latestFixTest, type TestableFixes } from "./facts";
import { type FixTestDeps, type PromptTestSubject, startFixTest } from "./start";

/** Fix tests on the database, the eval core, the sandboxes and the usage limits (RTL-2304). */

const logger = getLogger("fix-tests");

/** Who starts a test that no person asked for. */
const AUTO = "auto";

export function liveFixTestDeps(db: ReturnType<typeof getDb> = getDb()): FixTestDeps {
  return {
    db,
    experiments: experimentDeps(),
    limits: usageLimits(),
    runsToday: (projectId) => sandboxRunsToday(projectId, db),
    configReads: (runs) => configReadsOf(runs, db),
    mayCopyContent: (projectId) => contentOptIn(projectId),
  };
}

/**
 * Starts the test of each fix that can be tested and has no test for its key yet. A project
 * without sandboxes starts none: its fixes stay "not tested". A test that a person started on this
 * version of the fix (on an eval they named) is theirs: no automatic test replaces it. A failure
 * of one fix is logged and does not stop the others.
 */
export async function autoTestFixes(
  projectId: string,
  subjects: ReadonlyMap<string, PromptTestSubject>,
  deps: FixTestDeps = liveFixTestDeps(),
): Promise<{ started: number }> {
  if (subjects.size === 0) return { started: 0 };
  if (!(await deps.experiments.sandboxes.enabled(projectId))) return { started: 0 };
  let started = 0;
  let organizationId: string | null = null;
  for (const fix of subjects.values()) {
    try {
      const newest = await latestFixTest(projectId, fix.fixId, deps);
      if (newest && newest.versionKey === fix.versionKey && newest.startedBy !== AUTO) continue;
      organizationId ??= (await getOrganizationByProjectId(projectId))?.id ?? null;
      if (!organizationId) return { started };
      const result = await startFixTest(
        { subject: { projectId, organizationId }, fix, startedBy: AUTO },
        deps,
      );
      if (result.created) started += 1;
    } catch (err) {
      logger.error({ err, project_id: projectId, fix_id: fix.fixId }, "fix_test_start_failed");
    }
  }
  return { started };
}

/** The facts of the fix tests over the database; the eval core is built only when a test exists. */
export function liveFactsDeps(db: ReturnType<typeof getDb> = getDb()): FactsDeps {
  return {
    db,
    configReads: (runs) => configReadsOf(runs, db),
    experiments: () => experimentDeps(),
  };
}

/** The newest test of each testable fix, over the database. */
export function liveFixTests(db: ReturnType<typeof getDb> = getDb()) {
  return (projectId: string, testable: TestableFixes) =>
    fixTestFacts(projectId, testable, liveFactsDeps(db));
}

/** What the example of a tested fix reads, over the eval core. */
export function liveExampleDeps(): ExampleDeps {
  const { experiments, traces } = experimentDeps();
  return {
    caseVersion: (versionId) => experiments.caseVersion(versionId),
    trialEvidence: (projectId, trialId) => experiments.trialEvidence(projectId, trialId),
    trialFromTrace: (projectId, trialId) => experiments.trialFromTrace(projectId, trialId),
    readContent: (projectId) => traces.readContent(projectId),
  };
}

/** The Test action's deps: a start queues the reconcile, so the fix's stage follows the test. */
export function liveTestFixDeps(): TestFixDeps {
  return {
    ...liveFixTestDeps(),
    afterStart: (projectId) => queueFixRequestsReconcile(projectId),
    now: () => new Date(),
  };
}
