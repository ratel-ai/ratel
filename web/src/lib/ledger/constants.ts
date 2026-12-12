import { getConfig } from "@/config";
import {
  AGENT_RUN_EVENT_TYPE,
  TURN_EVENT_TYPES,
  TURN_EVENT_TYPES_WITH_AGENT_RUNS,
} from "@/lib/ingest/trace-events/turns-schedule";

/**
 * Tuning knobs for the turn ledger. Every boundary threshold is configurable (`traceTurns`
 * in `web/src/config.ts`) so a deployment can correct the inferred-turn rule without a release. Pure code takes a
 * {@link TurnConfig} argument defaulting to these, so tests pin their own values.
 *
 * Owned (ADR-0004): `TURN_EVENT_TYPES` (with `AGENT_RUN_EVENT_TYPE` and
 * `TURN_EVENT_TYPES_WITH_AGENT_RUNS`, RC-742) has one source, the ingest kick in
 * `lib/ingest/trace-events/turns-schedule.ts`, re-exported here so the ledger reads the
 * same list that triggers it. The imported source ids are upstream's exact set less the one
 * that names a vendor this repository cannot write; an importer adds its own (see below).
 */

/** The runtime event types a turn is made of. Mirrors the partial index on `trace_events`. */
/** An agent or workflow run of an OTLP trace (RC-742), and the types a build reads with `toolRunInsights` on. */
export { AGENT_RUN_EVENT_TYPE, TURN_EVENT_TYPES, TURN_EVENT_TYPES_WITH_AGENT_RUNS };

/** A silence longer than this between two events of a session starts a new inferred turn. */
export const INFERRED_TURN_GAP_MS = getConfig().traceTurns.inferredGapMs;
/** An inferred turn never holds more steps than this. */
export const TURN_STEP_CAP = getConfig().traceTurns.stepCap;
/** An inferred turn never spans more event time than this. */
export const TURN_DURATION_CAP_MS = getConfig().traceTurns.durationCapMs;
/** A turn whose session has been quiet (by receipt time) this long is closed. */
export const TURN_IDLE_CLOSE_MS = getConfig().traceTurns.idleCloseMs;

const IMPORTED_SOURCE_IDS_KEY = Symbol.for("ratel.platform.importedSourceIds");

/**
 * The `source_id` an Agent health import stores its runs under (`<source>-import`, the
 * `service.name` its spans carry). An import is history read once: nothing more arrives for
 * its runs. Exact ids, as upstream's: a live runtime whose id only ends in `-import` is live
 * telemetry. An importer names any other id through the imported-runs port
 * ({@link registerImportedSourceIds}). One set per process, kept on `globalThis`: the boot
 * hook that registers and the pages that read may each load this module.
 */
export const IMPORTED_SOURCE_IDS: ReadonlySet<string> = importedSourceIds();

function importedSourceIds(): Set<string> {
  const store = globalThis as { [IMPORTED_SOURCE_IDS_KEY]?: Set<string> };
  store[IMPORTED_SOURCE_IDS_KEY] ??= new Set([
    "langfuse-import",
    "langsmith-import",
    "postgres-import",
  ]);
  return store[IMPORTED_SOURCE_IDS_KEY];
}

/** Add the source ids an importer stores its runs under. Exact strings; idempotent. */
export function registerImportedSourceIds(ids: readonly string[]): void {
  const set = importedSourceIds();
  for (const id of ids) set.add(id);
}

/** Whether a row came from an Agent health import rather than live telemetry. */
export function isImportedSourceId(sourceId: string | null | undefined): boolean {
  return typeof sourceId === "string" && IMPORTED_SOURCE_IDS.has(sourceId);
}

/** A gateway row this close to a native row it summarizes is the same fact. */
export const GATEWAY_DEDUPE_WINDOW_MS = getConfig().traceTurns.gatewayDedupeMs;
/** An invocation end without an `invocation_id` pairs with a start at most this old. */
export const INVOCATION_PAIRING_WINDOW_MS = getConfig().traceTurns.pairingWindowMs;

/** Hit ids kept per search step; bounds the row and every attribution scan. */
export const MAX_STEP_HIT_IDS = 32;

/** Events read per build page. */
export const TURN_BUILD_PAGE_LIMIT = 5_000;
/** Pages one build job processes before handing the rest to a fresh job. */
export const TURN_BUILD_MAX_PAGES = 10;
/** Wall-clock budget of one build job, well inside the stale-job reaper. */
export const TURN_BUILD_TIME_BUDGET_MS = 4 * 60_000;
/** The first build seeds from this window, the runtime-event retention. A cursor
 * older than it means events were pruned before they were built. */
export const TURN_BUILD_SEED_WINDOW_DAYS = 30;
/** The cron safety net skips a project whose last build errored this recently. */
export const TURN_BUILD_ERROR_BACKOFF_MS = 60 * 60_000;
/** Projects the cron safety net enqueues per tick at most. */
export const TURN_BUILD_DUE_LIMIT = 200;
/**
 * An open transaction younger than this can be an ingest that has not written its rows yet, so
 * the build reads only rows received before it started (`turnEventsHorizon`). It is also the
 * longest time a build waits for such transactions to end. An open writer of `trace_events`
 * holds the build back at any age.
 */
export const TURN_BUILD_SETTLE_MS = 10_000;
/** How often a waiting build looks again whether the transactions before its rows ended. */
export const TURN_BUILD_SETTLE_POLL_MS = 100;

/** The boundary thresholds, as one value the pure pipeline can take. */
export interface TurnConfig {
  gapMs: number;
  stepCap: number;
  durationCapMs: number;
  idleCloseMs: number;
  gatewayDedupeMs: number;
  pairingWindowMs: number;
}

export const DEFAULT_TURN_CONFIG: TurnConfig = {
  gapMs: INFERRED_TURN_GAP_MS,
  stepCap: TURN_STEP_CAP,
  durationCapMs: TURN_DURATION_CAP_MS,
  idleCloseMs: TURN_IDLE_CLOSE_MS,
  gatewayDedupeMs: GATEWAY_DEDUPE_WINDOW_MS,
  pairingWindowMs: INVOCATION_PAIRING_WINDOW_MS,
};
