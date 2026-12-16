/**
 * Generic async job runner, the durable backbone for background work. A route or action enqueues
 * a `queued` job row and returns immediately; this runner (kicked off by Next's `after()` after
 * the response, by the in-process scheduler, or by the cron drain) claims queued jobs, runs the
 * handler the registry supplies for their `kind`, and records the outcome.
 *
 * Pure orchestration: the store and the handlers are injected, so the claim, run, done/error
 * state machine is unit-testable without infrastructure. A handler throwing marks just that job
 * `error` and never aborts the drain.
 */
import type { JobHandler, JobRecord as RegistryJobRecord } from "@/lib/contracts/registry";
import { withProjectWrites } from "@/lib/platform/db/project-writes";
import { getLogger } from "@/lib/platform/logger";
import {
  type BackgroundObservability,
  type BackgroundObservabilityDeps,
  createBackgroundObservability,
} from "./observability";
import { jobBudgetMs } from "./policy";

export type { JobHandler };
/** Job kinds are open strings: each module registers the ones it handles. */
export type JobKind = string;
export type JobStatus = "queued" | "running" | "done" | "error";

/** The minimal job shape a handler needs (the claimed, now-`running` row). */
export interface JobRecord extends RegistryJobRecord {
  status: JobStatus;
  /** When it was queued; with the claim time, how long it waited. */
  createdAt?: Date;
}

/** The DB surface the runner drives; implemented by `lib/jobs/queries.ts`. */
export interface JobStore {
  /** Atomically claim the next `queued` job, or null when the queue is empty. */
  claimNextQueued(
    projectId?: string,
    createdBefore?: Date,
    options?: {
      avoidProjects?: readonly string[];
      kinds?: { only?: readonly string[]; except?: readonly string[] };
    },
  ): Promise<JobRecord | null>;
  /** The instant a drain starts, on the clock the queue stamps `created_at` with. */
  queueClock?(): Promise<Date>;
  /** True only when the running job was transitioned to done. */
  markDone(id: string, result: unknown): Promise<boolean>;
  /** True only when the running job was transitioned to error. */
  markError(id: string, error: string): Promise<boolean>;
}

export interface DrainJobsOptions {
  projectId?: string;
  max?: number;
  observer?: BackgroundObservability;
  observability?: BackgroundObservabilityDeps;
  /** Called after each finished job, done or failed: the sign that the drain makes progress. */
  onJobFinished?: () => void;
  /** Only these kinds, or all but these (the worker's import lane, RC-40). */
  kinds?: { only?: readonly string[]; except?: readonly string[] };
}

const logger = getLogger("jobs/runner");

/**
 * Drain the jobs queued before the drain started until none is left (or the `max` safety cap is
 * hit). Jobs queued while it runs wait for the next drain. A missing handler or a throwing
 * handler marks that one job `error` and the loop continues.
 */
export async function drainJobs(
  store: JobStore,
  handlers: Partial<Record<string, JobHandler>>,
  opts: DrainJobsOptions = {},
): Promise<{ done: number; failed: number }> {
  const max = opts.max ?? 100;
  const observability =
    opts.observer ??
    (opts.observability ? createBackgroundObservability(opts.observability) : undefined);
  let done = 0;
  let failed = 0;
  const createdBefore = await store.queueClock?.();
  // Across projects, take turns: the projects this drain just served go to the back of the line
  // for its next claims.
  const served: string[] = [];

  for (let i = 0; i < max; i++) {
    const job = opts.projectId
      ? await store.claimNextQueued(
          opts.projectId,
          createdBefore,
          opts.kinds ? { kinds: opts.kinds } : undefined,
        )
      : await store.claimNextQueued(undefined, createdBefore, {
          avoidProjects: served,
          ...(opts.kinds ? { kinds: opts.kinds } : {}),
        });
    if (!job) break;
    if (!opts.projectId) {
      const at = served.indexOf(job.projectId);
      if (at >= 0) served.splice(at, 1);
      served.push(job.projectId);
      if (served.length > 50) served.shift();
    }
    const startedAt = observability?.now() ?? Date.now();
    const waitMs = job.createdAt ? Math.max(0, startedAt - job.createdAt.getTime()) : null;
    try {
      const handler = handlers[job.kind];
      if (!handler) throw new Error(`no handler for job kind: ${job.kind}`);
      // Its transactions take the project row first: a project delete never deadlocks with it.
      const result = await withProjectWrites(job.projectId, () => handler(job));
      const transitioned = await store.markDone(job.id, result ?? null);
      const durationMs = Math.max(0, (observability?.now() ?? Date.now()) - startedAt);
      if (transitioned) {
        await observability?.trackProjectEvent("job_completed", job.projectId, {
          kind: job.kind,
          job_id: job.id,
          duration_ms: durationMs,
        });
        logJobFinished(job, "done", durationMs, waitMs);
        done++;
      } else {
        logLateResult(job, "done", durationMs);
      }
    } catch (err) {
      const durationMs = Math.max(0, (observability?.now() ?? Date.now()) - startedAt);
      const eventProperties = { kind: job.kind, job_id: job.id, duration_ms: durationMs };
      const captureProperties = { ...eventProperties, project_id: job.projectId };
      const transitioned = await store.markError(
        job.id,
        err instanceof Error ? err.message : String(err),
      );
      if (transitioned) {
        if (observability) {
          observability.reportException(
            "job_failed",
            err,
            `project:${job.projectId}`,
            captureProperties,
          );
          await observability.trackProjectEvent("job_failed", job.projectId, eventProperties);
        } else {
          logger.error({ ...captureProperties, err }, "job_failed");
        }
        logJobFinished(job, "error", durationMs, waitMs);
        failed++;
      } else {
        logLateResult(job, "error", durationMs);
      }
    }
    opts.onJobFinished?.();
  }

  return { done, failed };
}

/**
 * One line per finished job, so job time, queue wait and outcome can be read per project and
 * per kind (`job_finished`), and a kind past its expected run time stands out (`job_over_budget`).
 */
export function jobFinishedLines(
  job: Pick<JobRecord, "id" | "projectId" | "kind">,
  outcome: "done" | "error",
  durationMs: number,
  waitMs: number | null,
): Array<{
  level: "info" | "warn";
  fields: Record<string, unknown>;
  msg: "job_finished" | "job_over_budget";
}> {
  const fields = {
    project_id: job.projectId,
    kind: job.kind,
    job_id: job.id,
    outcome,
    duration_ms: durationMs,
    wait_ms: waitMs,
  };
  const budgetMs = jobBudgetMs(job.kind);
  return [
    { level: "info", fields, msg: "job_finished" },
    ...(durationMs > budgetMs
      ? [
          {
            level: "warn" as const,
            fields: { ...fields, budget_ms: budgetMs },
            msg: "job_over_budget" as const,
          },
        ]
      : []),
  ];
}

/**
 * The line for a result the store refused because the job had already left `running` (the
 * reaper moved it to `error`), so a late result leaves a trace instead of vanishing.
 */
export function jobLateResultLine(
  job: Pick<JobRecord, "id" | "projectId" | "kind">,
  outcome: "done" | "error",
  durationMs: number,
): { level: "warn"; fields: Record<string, unknown>; msg: "job_late_result_ignored" } {
  return {
    level: "warn",
    fields: {
      project_id: job.projectId,
      kind: job.kind,
      job_id: job.id,
      outcome,
      duration_ms: durationMs,
    },
    msg: "job_late_result_ignored",
  };
}

function logJobFinished(
  job: JobRecord,
  outcome: "done" | "error",
  durationMs: number,
  waitMs: number | null,
): void {
  for (const line of jobFinishedLines(job, outcome, durationMs, waitMs)) {
    logger[line.level](line.fields, line.msg);
  }
}

function logLateResult(job: JobRecord, outcome: "done" | "error", durationMs: number): void {
  const line = jobLateResultLine(job, outcome, durationMs);
  logger[line.level](line.fields, line.msg);
}
