import type { SessionTimeline, ToolCall } from "./types";

/**
 * What is usual for each tool, so an issue can be told from the tool's own
 * normal and not from every other tool's: how often it fails and how long the
 * session waits on it, for the whole window and per segment (the harness or
 * agent the call ran in). A broad tool is only ever compared with itself, and
 * a segment with the same tool in the others. Pure.
 */

export interface ToolStats {
  calls: number;
  /** Calls that finished, ok or failed: the base of a failure rate. */
  finished: number;
  failures: number;
  sessions: number;
  /** Sessions where the tool failed at least once. */
  failedSessions: number;
  /** Waited time of its calls that say how long they took. */
  waited: number[];
  /** How long its calls that worked took: what "turned down at once" is measured against. */
  okMs: number[];
}

export interface ToolBaselines {
  byTool: ReadonlyMap<string, ToolStats>;
  /** `<toolId>|<segment>`, for calls that name their segment. */
  bySegment: ReadonlyMap<string, ToolStats>;
  /** Every finished call of the window, failed or not, and the failed ones: the project's own rate. */
  project: { finished: number; failures: number };
  /** Every call of each segment, of any tool: a tool's share of a segment's work. */
  segmentCalls: ReadonlyMap<string, number>;
}

const empty = (): ToolStats => ({
  calls: 0,
  finished: 0,
  failures: 0,
  sessions: 0,
  failedSessions: 0,
  waited: [],
  okMs: [],
});

export function toolBaselines(timelines: readonly SessionTimeline[]): ToolBaselines {
  const byTool = new Map<string, ToolStats>();
  const bySegment = new Map<string, ToolStats>();
  const project = { finished: 0, failures: 0 };
  const segmentCalls = new Map<string, number>();
  for (const timeline of timelines) {
    const seen = new Set<string>();
    const failedIn = new Set<string>();
    for (const call of timeline.calls) {
      const keys = [call.toolId, ...(call.segment ? [`${call.toolId}|${call.segment}`] : [])];
      keys.forEach((key, index) => {
        const map = index === 0 ? byTool : bySegment;
        const stats = map.get(key) ?? empty();
        map.set(key, stats);
        stats.calls += 1;
        if (call.outcome !== "unfinished") stats.finished += 1;
        if (call.outcome === "error") stats.failures += 1;
        if (call.waitedMs !== null) stats.waited.push(call.waitedMs);
        if (call.outcome === "ok" && call.tookMs !== null) stats.okMs.push(call.tookMs);
        if (!seen.has(key)) {
          seen.add(key);
          stats.sessions += 1;
        }
        if (call.outcome === "error" && !failedIn.has(key)) {
          failedIn.add(key);
          stats.failedSessions += 1;
        }
      });
      if (call.segment) segmentCalls.set(call.segment, (segmentCalls.get(call.segment) ?? 0) + 1);
      if (call.outcome !== "unfinished") project.finished += 1;
      if (call.outcome === "error") project.failures += 1;
    }
  }
  return { byTool, bySegment, project, segmentCalls };
}

/** The value at a quantile of sorted numbers (the lower one at a tie), or null when there are none. */
export function quantile(sorted: readonly number[], q: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * q)))]!;
}

export const median = (values: readonly number[]): number | null =>
  quantile(
    [...values].sort((a, b) => a - b),
    0.5,
  );

/** How far the first rate is above the second, in standard errors (a two-proportion z); 0 when either side is empty. */
export function proportionZ(x1: number, n1: number, x2: number, n2: number): number {
  if (n1 === 0 || n2 === 0) return 0;
  const pooled = (x1 + x2) / (n1 + n2);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  if (se === 0) return 0;
  return (x1 / n1 - x2 / n2) / se;
}

/**
 * How far the first sample sits above the second, in standard errors of the
 * rank-sum (Mann-Whitney U, normal approximation, ties at their mean rank).
 * Positive when the first is larger. Reads ranks only, so one very long call
 * moves it no more than any other.
 */
export function rankSumZ(a: readonly number[], b: readonly number[]): number {
  const n1 = a.length;
  const n2 = b.length;
  if (n1 === 0 || n2 === 0) return 0;
  const all = [
    ...a.map((value) => ({ value, first: true })),
    ...b.map((value) => ({ value, first: false })),
  ].sort((x, y) => x.value - y.value);
  let rankSum = 0;
  let i = 0;
  while (i < all.length) {
    let j = i;
    while (j + 1 < all.length && all[j + 1]!.value === all[i]!.value) j += 1;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) if (all[k]!.first) rankSum += rank;
    i = j + 1;
  }
  const u = rankSum - (n1 * (n1 + 1)) / 2;
  const sigma = Math.sqrt((n1 * n2 * (n1 + n2 + 1)) / 12);
  return sigma === 0 ? 0 : (u - (n1 * n2) / 2) / sigma;
}

/** A failure rate, 0 when nothing finished. */
export const failureRate = (stats: Pick<ToolStats, "failures" | "finished">): number =>
  stats.finished > 0 ? stats.failures / stats.finished : 0;

/** The calls of every session, by tool, in time order. */
export function callsByTool(
  timelines: readonly SessionTimeline[],
): Map<string, { call: ToolCall; sessionId: string }[]> {
  const out = new Map<string, { call: ToolCall; sessionId: string }[]>();
  for (const timeline of timelines) {
    for (const call of timeline.calls) {
      const list = out.get(call.toolId) ?? [];
      out.set(call.toolId, list);
      list.push({ call, sessionId: timeline.sessionId });
    }
  }
  for (const list of out.values())
    list.sort((a, b) => a.call.at - b.call.at || (a.call.eventId < b.call.eventId ? -1 : 1));
  return out;
}

/** A failure this much faster than the tool's usual successful call was turned down before any work: on its arguments. */
export const REJECTED_SHARE_OF_OK = 0.5;

/** The longest a failed call of the tool can take and still count as turned down at once; null when its successes say no time. */
export function rejectedWithinMs(
  stats: Pick<ToolStats, "okMs"> | undefined,
  floorMs: number,
): number | null {
  const usual = stats ? median(stats.okMs) : null;
  return usual === null ? null : Math.max(floorMs, usual * REJECTED_SHARE_OF_OK);
}
