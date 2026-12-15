import { after } from "next/server";
import {
  type BackgroundObservabilityDeps,
  createBackgroundObservability,
  defaultBackgroundObservabilityDeps,
} from "@/lib/jobs/observability";
import { enqueueJob } from "@/lib/jobs/queries";
import { runsJobsAfterResponse } from "@/lib/jobs/role";
import type { JobKind } from "@/lib/jobs/runner";
import { drainProjectJobs } from "@/lib/jobs/store";

/** A route-shaped result: HTTP status + JSON body. */
export interface EnqueueResult {
  status: number;
  body: unknown;
}

export interface ScheduleProjectDrainDeps {
  after: (callback: () => void | Promise<void>) => void;
  drainProjectJobs: typeof drainProjectJobs;
  observability: BackgroundObservabilityDeps;
  /** Whether this process runs jobs after its responses (`APP_ROLE`, lib/jobs/role.ts). */
  runsJobs?: () => boolean;
}

const defaultScheduleProjectDrainDeps: ScheduleProjectDrainDeps = {
  after: (callback) => after(callback),
  drainProjectJobs,
  observability: defaultBackgroundObservabilityDeps,
  runsJobs: () => runsJobsAfterResponse(),
};

/**
 * Enqueue + post-response drain for a project the caller has ALREADY authorized and
 * resolved to an id (e.g. a manual match quality run). Enqueues the job,
 * schedules an `after()` drain so the work runs server-side and survives the client
 * closing the tab, and returns `202 { jobId }`. A failure in the drain is logged and
 * captured; the cron backstop retries queued jobs.
 */
export async function enqueueForProjectId(
  projectId: string,
  kind: JobKind,
  payload: unknown,
): Promise<EnqueueResult> {
  const { id } = await enqueueJob({ projectId, kind, payload });
  scheduleProjectDrain(projectId);
  return { status: 202, body: { jobId: id } };
}

export function scheduleProjectDrain(
  projectId: string,
  deps: ScheduleProjectDrainDeps = defaultScheduleProjectDrainDeps,
): void {
  // An API-only process (APP_ROLE=api) only queues: the worker runs the job, so
  // a customer's request never shares its task with analysis.
  if (deps.runsJobs && !deps.runsJobs()) return;
  const observability = createBackgroundObservability(deps.observability);
  deps.after(async () => {
    try {
      await deps.drainProjectJobs(projectId);
    } catch (error) {
      observability.reportException("after response drain failed", error, `project:${projectId}`, {
        operation: "after_drain",
        project_id: projectId,
      });
    }
  });
}

/**
 * `scheduleProjectDrain` for work that comes in rounds. A drain takes only the jobs queued before
 * it started, so what a round queues waits for the next drain: the turn build queues the first
 * reading, and the reading queues what reads it. This runs up to `rounds` drains one after the
 * other, after the response, and stops at the first one that found nothing to do. For a project
 * that must be read at once (the sample project of a new workspace), not for a customer's ingest.
 */
export function scheduleProjectDrains(
  projectId: string,
  rounds: number,
  deps: ScheduleProjectDrainDeps = defaultScheduleProjectDrainDeps,
): void {
  scheduleProjectDrain(projectId, {
    ...deps,
    drainProjectJobs: async (id, ...rest) => {
      const total = { done: 0, failed: 0 };
      for (let round = 0; round < rounds; round += 1) {
        const result = await deps.drainProjectJobs(id, ...rest);
        total.done += result.done;
        total.failed += result.failed;
        if (result.done + result.failed === 0) break;
      }
      return total;
    },
  });
}
