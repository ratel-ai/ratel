import { drainSteps } from "@/lib/composition/registry";
import type { DrainStep } from "@/lib/contracts/registry";
import { getLogger } from "@/lib/platform/logger";
import { messageWithoutQueryParams } from "@/lib/platform/query-error";
import { isTransientError } from "@/lib/platform/transient-error";
import { LONG_JOB_KINDS, RUN_IMPORT_JOB } from "./kinds";
import {
  type BackgroundObservability,
  type BackgroundObservabilityDeps,
  createBackgroundObservability,
  defaultBackgroundObservabilityDeps,
} from "./observability";
import { dataRetention } from "./retention";
import { appRole } from "./role";
import { drainProjectJobs } from "./store";

/**
 * One cron tick (owned port of upstream's `lib/cron/drain.ts`): the registered `before` steps (the safety-net
 * enqueues), the job drain, then the registered `after` steps (sweeps, refreshes, and the pruning
 * passes that run only with retention on). Every step is isolated: a failure is recorded under
 * its name and never costs the drain its job durability. The tick always emits
 * `cron_drain_completed`, stamped `ok: false` with the reason when it threw, and with upstream's
 * per-area error lists (`DRAIN_ERROR_AREAS`). The cron route runs it after its answer
 * (`background-drain.ts`).
 *
 * Upstream enumerated its steps in this file; here `jobs/` knows only the registry, so a module
 * (core or private) adds a step by exporting it from its `register.ts`. Two deliberate changes
 * from upstream: every step is isolated (upstream let the query-categorization enqueue and the
 * retention prunes throw, which failed the whole tick), and a step emits its own typed event
 * when it did work (upstream emitted `trace_summaries_refreshed` and friends from here).
 */
export interface DrainCronDeps {
  steps: DrainStep[];
  /** `onJobFinished` runs after each finished job: the sign the worker's watchdog reads. */
  drainProjectJobs: (onJobFinished?: () => void) => Promise<{ done: number; failed: number }>;
  /**
   * Whether this tick may delete anything; steps marked `retentionOnly` are skipped otherwise. A
   * function is asked once per tick, and a failed answer is off.
   */
  retentionEnabled?: boolean | (() => Promise<boolean>);
  observability?: BackgroundObservabilityDeps;
  /**
   * The ticks in a row each step has failed, kept across ticks of this process. A step is
   * reported to the exception tracker from its second failure in a row.
   */
  stepFailures?: Map<string, number>;
  logWarn?: (message: string, fields: Record<string, unknown>) => void;
  /** The wait before a retry. */
  sleep?: (ms: number) => Promise<void>;
}

export type DrainSummary = {
  ok: boolean;
  done: number;
  failed: number;
  retention: boolean;
  steps: Record<string, unknown>;
  errors?: Record<string, string>;
  error?: string;
  duration_ms: number;
};

/** Whether this tick deletes past retention (`retention.ts`: the setting, else the install's default). */
export async function dataRetentionEnabled(
  deps: Parameters<typeof dataRetention>[0] = {},
): Promise<boolean> {
  return (await dataRetention(deps)).enabled;
}

/** A step failure reaches the exception tracker from this many ticks in a row. */
export const STEP_FAILURES_TO_REPORT = 2;
/** The wait before a step's retry after a short-lived failure. */
export const STEP_RETRY_DELAY_MS = 2_000;

const logger = getLogger("jobs/drain");
/** The failure streaks of this process's ticks: the cron route and the worker run one each. */
const stepFailures = new Map<string, number>();

const defaultDeps = (): DrainCronDeps => ({
  steps: drainSteps(),
  // Imports have their own lane in the worker (RC-40): the cron drain never waits behind one.
  drainProjectJobs: (onJobFinished) =>
    drainProjectJobs(undefined, undefined, {
      // Only the worker has the lane of the long jobs: elsewhere the tick builds images too.
      kinds: { except: appRole() === "worker" ? LONG_JOB_KINDS : [RUN_IMPORT_JOB] },
      onJobFinished,
    }),
  retentionEnabled: () => dataRetentionEnabled(),
  observability: defaultBackgroundObservabilityDeps,
});

/**
 * Run one tick and return its summary; the HTTP route and the in-process scheduler both call this.
 * `onJobFinished` runs after each job the tick's drain finishes (the worker's watchdog).
 */
export async function runDrainTick(
  deps: DrainCronDeps = defaultDeps(),
  onJobFinished?: () => void,
): Promise<DrainSummary> {
  const observability = createBackgroundObservability(
    deps.observability ?? defaultBackgroundObservabilityDeps,
  );
  const steps: StepRunner = {
    observability,
    errors: {},
    failures: deps.stepFailures ?? stepFailures,
    logWarn: deps.logWarn ?? ((message, fields) => logger.warn(fields, message)),
    sleep: deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
  };
  const startedAt = observability.now();
  const retention =
    typeof deps.retentionEnabled === "function"
      ? await deps.retentionEnabled().catch(() => false)
      : deps.retentionEnabled !== false;
  const summary: Record<string, unknown> = {};
  const { errors } = steps;
  let done = 0;
  let failed = 0;
  let ok = false;
  let error: string | undefined;
  try {
    for (const step of deps.steps.filter((s) => s.phase === "before")) {
      summary[step.name] = await isolated(step, steps);
    }
    ({ done, failed } = await deps.drainProjectJobs(onJobFinished));
    for (const step of deps.steps.filter((s) => s.phase === "after")) {
      if (step.retentionOnly && !retention) {
        summary[step.name] = "skipped";
        continue;
      }
      summary[step.name] = await isolated(step, steps);
    }
    ok = true;
  } catch (thrown) {
    error = thrown instanceof Error ? thrown.message : String(thrown);
  }
  const result: DrainSummary = {
    ok,
    done,
    failed,
    retention,
    steps: summary,
    ...(Object.keys(errors).length > 0 ? { errors } : {}),
    ...(error !== undefined ? { error } : {}),
    duration_ms: Math.max(0, observability.now() - startedAt),
  };
  await observability.trackSystemEvent("cron_drain_completed", "system:cron", {
    ok,
    done,
    failed,
    retention,
    duration_ms: result.duration_ms,
    ...heartbeatProperties(summary),
    ...heartbeatErrors(errors),
    ...(error !== undefined ? { error } : {}),
  });
  return result;
}

interface StepRunner {
  observability: BackgroundObservability;
  errors: Record<string, string>;
  failures: Map<string, number>;
  logWarn: (message: string, fields: Record<string, unknown>) => void;
  sleep: (ms: number) => Promise<void>;
}

/**
 * Run a step whose failure should degrade the drain rather than end it. A step marked
 * `retryOnTransient` runs once more after a short-lived connection failure. A failure is a
 * warning with the step's name; from its second tick in a row it is also reported to the
 * exception tracker (with the error log), and each failure after it too, until the step works.
 */
async function isolated(step: DrainStep, runner: StepRunner): Promise<unknown> {
  try {
    const result = (await runWithRetry(step, runner)) ?? null;
    runner.failures.delete(step.name);
    return result;
  } catch (thrown) {
    const streak = (runner.failures.get(step.name) ?? 0) + 1;
    runner.failures.set(step.name, streak);
    runner.errors[step.name] = thrown instanceof Error ? thrown.message : String(thrown);
    const fields = { step: step.name, consecutive_failures: streak };
    if (streak >= STEP_FAILURES_TO_REPORT) {
      runner.observability.reportException("drain step failed", thrown, "system:cron", fields);
    } else {
      runner.logWarn("drain step failed", { ...fields, err: thrown });
    }
    return null;
  }
}

async function runWithRetry(step: DrainStep, runner: StepRunner): ReturnType<DrainStep["run"]> {
  try {
    return await step.run();
  } catch (thrown) {
    if (!step.retryOnTransient || !isTransientError(thrown)) throw thrown;
    runner.logWarn("drain step retried", { step: step.name, err: thrown });
    await runner.sleep(STEP_RETRY_DELAY_MS);
    return step.run();
  }
}

/**
 * Upstream's per-area error lists on the heartbeat (`traceSummaryErrors`, `qualityErrors`, ...),
 * each entry `<step>: <message>`, by the area upstream filed each step under. A step upstream did
 * not isolate (its failure failed the whole tick) lands in `otherErrors`.
 */
export const DRAIN_ERROR_AREAS: Readonly<Record<string, string>> = {
  trace_turns_build_enqueue: "traceSignalErrors",
  turn_sources_backfill_enqueue: "traceSignalErrors",
  sealed_import_expiry: "traceSignalErrors",
  trace_signal_sweep: "traceSignalErrors",
  intent_graph_fold_enqueue: "intentGraphErrors",
  intent_graph_revisions_prune: "intentGraphErrors",
  intent_engine_enqueue: "intentEngineErrors",
  intent_engine_expire: "intentEngineErrors",
  task_scores_enqueue: "taskScoreErrors",
  otlp_raw_prune: "otlpRawErrors",
  trace_summary_refresh: "traceSummaryErrors",
  trace_summary_prune: "traceSummaryErrors",
  quality_snapshot_refresh: "qualityErrors",
  match_quality_sweep: "matchQualityErrors",
  what_if_prune: "whatIfErrors",
};

function heartbeatErrors(errors: Record<string, string>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [step, message] of Object.entries(errors)) {
    const area = DRAIN_ERROR_AREAS[step] ?? "otherErrors";
    // The heartbeat goes to the event tracker: a failed query without its parameter values.
    out[area] = [...(out[area] ?? []), `${step}: ${messageWithoutQueryParams(message)}`];
  }
  return out;
}

/**
 * Step results as flat heartbeat properties: a numeric result lands under the step's name, an
 * object's numeric and boolean fields land under their own names. Upstream's heartbeat was one
 * flat object and its dashboards join on those keys, so a step keeps them by naming its fields
 * the same way; a field two steps both report is last-writer-wins.
 */
function heartbeatProperties(summary: Record<string, unknown>): Record<string, number | boolean> {
  const out: Record<string, number | boolean> = {};
  for (const [name, value] of Object.entries(summary)) {
    if (typeof value === "number") out[name] = value;
    else if (value && typeof value === "object") {
      for (const [field, v] of Object.entries(value as Record<string, unknown>)) {
        if (typeof v === "number" || typeof v === "boolean") out[field] = v;
      }
    }
  }
  return out;
}
