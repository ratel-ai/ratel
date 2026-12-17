import type { TurnSourceFilter } from "@/lib/ledger/types";
import type { ComputeOutcome } from "@/lib/readings/trace-signals/signals/compute";

/**
 * Recent fixed-window readings (`healthFixedWindow`, RP-1800), so Agent health does not run the
 * detectors over the whole window on every load. One reading reads every turn of the window and
 * can take up to its 20 s budget; it holds the process while it does, and other requests on it
 * (ingest among them) wait.
 *
 * Stale-while-revalidate, in this process: a fresh reading is reused; a stale one is shown at once
 * while one refresh runs; a cold one is computed, and a caller that cannot wait gets null (the
 * page then shows the stored issues) while it computes for the next load. Loads that arrive while
 * a reading computes share it. A null reading (over its budget, a failed read) is kept as well, so
 * a project too big for the budget is not read again on every load.
 */

/** One fixed-window reading, as the page model uses it. */
export interface FixedWindowReading {
  outcome: ComputeOutcome;
  days: number;
  computedAt: Date;
  /** The end of the window the reading read: its figures are of `until - days` to `until`. */
  until: Date;
}

export interface FixedWindowCacheOptions {
  /** Reused as is for this long. */
  freshMs: number;
  /** Shown while a refresh runs until this age; past it, a reading is cold again. */
  staleMs: number;
  /** At most this many windows are kept; the oldest is dropped first. */
  max: number;
}

export interface FixedWindowCache {
  /**
   * The reading for `key` at `now` (ms). `compute` runs at most once at a time per key. With
   * `waitWhenCold` off, a key with nothing kept answers null at once and computes in the
   * background. A `compute` that throws is not kept: waiting callers get the error, the next
   * load tries again.
   */
  read(
    key: string,
    now: number,
    compute: () => Promise<FixedWindowReading | null>,
    options: { waitWhenCold: boolean },
  ): Promise<FixedWindowReading | null>;
}

export const FIXED_WINDOW_FRESH_MS = 5 * 60_000;
export const FIXED_WINDOW_STALE_MS = 60 * 60_000;
const FIXED_WINDOW_CACHE_MAX = 500;

interface Entry {
  at: number;
  reading: FixedWindowReading | null;
}

export function createFixedWindowCache({
  freshMs,
  staleMs,
  max,
}: FixedWindowCacheOptions): FixedWindowCache {
  // Insertion order is age order: a refreshed key is re-inserted at the end.
  const kept = new Map<string, Entry>();
  const inFlight = new Map<string, Promise<FixedWindowReading | null>>();

  function keep(key: string, entry: Entry): void {
    kept.delete(key);
    kept.set(key, entry);
    while (kept.size > max) {
      const oldest = kept.keys().next();
      if (oldest.done) break;
      kept.delete(oldest.value);
    }
  }

  function start(
    key: string,
    now: number,
    compute: () => Promise<FixedWindowReading | null>,
  ): Promise<FixedWindowReading | null> {
    const running = inFlight.get(key);
    if (running) return running;
    const pending = compute()
      .then((reading) => {
        keep(key, { at: now, reading });
        return reading;
      })
      .finally(() => {
        if (inFlight.get(key) === pending) inFlight.delete(key);
      });
    inFlight.set(key, pending);
    return pending;
  }

  /** Runs `compute` without anyone waiting: a failure is the computation's to report. */
  function inBackground(
    key: string,
    now: number,
    compute: () => Promise<FixedWindowReading | null>,
  ): void {
    start(key, now, compute).catch(() => undefined);
  }

  return {
    async read(key, now, compute, { waitWhenCold }) {
      const entry = kept.get(key);
      const age = entry ? now - entry.at : Number.POSITIVE_INFINITY;
      if (entry && age <= freshMs) return entry.reading;
      if (entry && age <= staleMs) {
        inBackground(key, now, compute);
        return entry.reading;
      }
      if (waitWhenCold) return start(key, now, compute);
      inBackground(key, now, compute);
      return null;
    },
  };
}

/** One window of one project, and of one source when the page shows one. */
export function fixedWindowCacheKey(
  projectId: string,
  days: number,
  source?: TurnSourceFilter,
): string {
  return JSON.stringify([projectId, days, source?.agentKey ?? null, source?.mcpServer ?? null]);
}

let shared: FixedWindowCache | undefined;

/** This process's cache, shared by the page, the Overview and the MCP operation. */
export function sharedFixedWindowCache(): FixedWindowCache {
  shared ??= createFixedWindowCache({
    freshMs: FIXED_WINDOW_FRESH_MS,
    staleMs: FIXED_WINDOW_STALE_MS,
    max: FIXED_WINDOW_CACHE_MAX,
  });
  return shared;
}
