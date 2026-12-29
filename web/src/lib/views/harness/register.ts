import type { JobRecord, Registration } from "@/lib/contracts/registry";
import { JOB_ASKS, jobAskFor } from "@/lib/jobs/job-ask";
import { inProjectLogContext } from "@/lib/jobs/project-context";
import { getLogger } from "@/lib/platform/logger";
import { evalGateSeams } from "@/lib/views/eval-gate/seams";
import { harnessEnabledForProject, harnessOffForAll } from "./gate";
import { harnessSpendSince, listOpenHarnessRuns } from "./queries";
import { ADVANCE_HARNESS_RUN_JOB, type AdvancePayload, queueHarnessRun } from "./queue";
import { advanceHarnessRun } from "./run";
import { liveHarnessDeps } from "./wiring";

/**
 * What the Harness optimizer contributes to the background machinery (ADR-0039): the job
 * `advance_harness_run`, and a drain step that queues it again for each open run, because a run
 * waits for its eval runs between two jobs. Both read the `harness` switch: off, nothing runs, and
 * an open run stays where it is.
 */

/** The open runs that one tick queues. */
const LIMIT = 500;

const logger = getLogger("harness/register");

export type HarnessRegistrationDeps = {
  offForAll: () => boolean;
  enabled: (projectId: string) => Promise<boolean>;
  listOpen: () => Promise<Array<{ id: string; projectId: string }>>;
  queue: (projectId: string, runId: string) => Promise<{ queued: boolean }>;
  advance: (projectId: string, runId: string) => Promise<unknown>;
};

export function createHarnessRegistration(deps: HarnessRegistrationDeps): Registration {
  const advance = async (job: JobRecord) => {
    if (!(await deps.enabled(job.projectId))) return { status: "off" };
    const { runId } = (job.payload ?? {}) as Partial<AdvancePayload>;
    if (!runId) return { status: "no_run" };
    return deps.advance(job.projectId, runId);
  };
  return {
    jobs: {
      [ADVANCE_HARNESS_RUN_JOB]: inProjectLogContext(
        jobAskFor<AdvancePayload>(JOB_ASKS.advance_harness_run),
        advance,
      ),
    },
    drainSteps: [
      {
        name: "harness_runs",
        phase: "before",
        run: async () => {
          if (deps.offForAll()) return { queuedHarnessRuns: 0 };
          let queuedHarnessRuns = 0;
          for (const { id, projectId } of await deps.listOpen()) {
            try {
              if (!(await deps.enabled(projectId))) continue;
              if ((await deps.queue(projectId, id)).queued) queuedHarnessRuns += 1;
            } catch (err) {
              logger.error({ err, project_id: projectId, run_id: id }, "harness_run_not_queued");
            }
          }
          return { queuedHarnessRuns };
        },
      },
    ],
  };
}

if (!evalGateSeams.spendSince.includes(harnessSpendSince)) {
  evalGateSeams.spendSince.push(harnessSpendSince);
}

export const harnessRegistration: Registration = createHarnessRegistration({
  offForAll: () => harnessOffForAll(),
  enabled: (projectId) => harnessEnabledForProject(projectId),
  listOpen: () => listOpenHarnessRuns(LIMIT),
  queue: (projectId, runId) => queueHarnessRun(projectId, runId),
  advance: async (projectId, runId) =>
    advanceHarnessRun(projectId, runId, await liveHarnessDeps(projectId)),
});
