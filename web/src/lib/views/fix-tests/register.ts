import { and, asc, eq, isNotNull } from "drizzle-orm";
import type { Registration } from "@/lib/contracts/registry";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { experimentDeps } from "@/lib/views/evals/experiment-deps";
import type { ExperimentDeps } from "@/lib/views/evals/experiments";
import { queueFixRequestsReconcile } from "@/lib/views/fix-requests/queue";
import { fixTests } from "./schema";

/**
 * The fix tests' registration (RTL-2304): one drain step, after the eval step, that ends each
 * running test whose two eval runs ended, and queues `reconcile_fix_requests` for its project, so
 * the fix's stage and its request follow the result. The queue reads the `fixRequests` switch.
 */

/** The running tests that one tick reads. */
const LIMIT = 50;

const logger = getLogger("fix-tests/register");

export type EndTestsDeps = {
  db: ReturnType<typeof getDb>;
  experiments: Pick<ExperimentDeps["experiments"], "get">;
  queue: (projectId: string) => Promise<void>;
  now: () => Date;
};

export async function endFinishedTests(deps: EndTestsDeps): Promise<{ endedTests: number }> {
  const running = await deps.db
    .select()
    .from(fixTests)
    // A start that never ended has no runs: it waits for a retry, never for this step.
    .where(
      and(
        eq(fixTests.status, "running"),
        isNotNull(fixTests.baselineExperimentId),
        isNotNull(fixTests.candidateExperimentId),
      ),
    )
    .orderBy(asc(fixTests.createdAt))
    .limit(LIMIT);
  let endedTests = 0;
  for (const test of running) {
    if (!test.baselineExperimentId || !test.candidateExperimentId) continue;
    const [baseline, candidate] = await Promise.all([
      deps.experiments.get(test.projectId, test.baselineExperimentId),
      deps.experiments.get(test.projectId, test.candidateExperimentId),
    ]);
    // A deleted run ends the test too: its result says what is missing.
    const ended = [baseline, candidate].every((run) => !run || run.state === "completed");
    if (!ended) continue;
    const [row] = await deps.db
      .update(fixTests)
      .set({ status: "completed", finishedAt: deps.now() })
      .where(and(eq(fixTests.id, test.id), eq(fixTests.status, "running")))
      .returning({ id: fixTests.id });
    if (!row) continue;
    endedTests += 1;
    await deps.queue(test.projectId);
  }
  return { endedTests };
}

export const fixTestsRegistration: Registration = {
  drainSteps: [
    {
      name: "fix_tests",
      phase: "after",
      run: async () => {
        try {
          return await endFinishedTests({
            db: getDb(),
            experiments: experimentDeps().experiments,
            queue: (projectId) => queueFixRequestsReconcile(projectId),
            now: () => new Date(),
          });
        } catch (err) {
          logger.error({ err }, "fix_tests_step_failed");
          return { endedTests: 0, fixTestErrors: 1 };
        }
      },
    },
  ],
};
