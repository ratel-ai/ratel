import type { ProblemThresholds } from "./thresholds";
import type { ProblemInstance, ProblemMetric, SessionTimeline, ToolCall } from "./types";

/**
 * Calls sent again with the same arguments after the first had answered
 * (`sessionIssueCoverage`). The waste needs no comparison to be proven: the
 * agent already had the result. Two readings:
 *
 * - the facts of a repeated call the rules already found: how many of its
 *   repeats came after the same call had answered, how long they took, and how
 *   many repeat a call of an earlier run of the session;
 * - short runs of a costly call (each taking {@link COSTLY_CALL_MS} or more)
 *   that the rule for long runs does not reach: two or three calls in a row,
 *   each sent after the one before answered. Pure.
 */

/** A call that takes this long is costly enough that sending it twice is worth a row. */
export const COSTLY_CALL_MS = 10_000;

const endOf = (call: ToolCall): number => call.at + (call.tookMs ?? 0);

/** What the repeats of `calls` (one session's, in order) were: after an answer, how long, from another run. */
function repeatsOf(calls: readonly ToolCall[]): Record<string, ProblemMetric> {
  const first = new Map<string, ToolCall>();
  let afterAnswer = 0;
  let laterRun = 0;
  let repeatedMs = 0;
  for (const call of calls) {
    if (call.argsKey === null || !call.argsExact) continue;
    const earlier = first.get(call.argsKey);
    if (!earlier) {
      first.set(call.argsKey, call);
      continue;
    }
    if (earlier.outcome !== "ok" || earlier.tookMs === null || call.at < endOf(earlier)) continue;
    afterAnswer += 1;
    repeatedMs += call.tookMs ?? 0;
    if ((earlier.traceId ?? null) !== (call.traceId ?? null)) laterRun += 1;
  }
  return { sameArgsAfterAnswer: afterAnswer, laterRunRepeats: laterRun, repeatedMs };
}

/** A repeated call the rules found, with what its repeats were. */
export function withRepeatFacts(
  instance: ProblemInstance,
  timeline: SessionTimeline,
): ProblemInstance {
  if (instance.kind !== "repeated_call") return instance;
  const ids = new Set(instance.eventIds ?? [instance.eventId]);
  const calls = timeline.calls.filter((call) => ids.has(call.eventId));
  return { ...instance, metrics: { ...instance.metrics, ...repeatsOf(calls) } };
}

/** Short runs of a costly call sent again with the same arguments after it answered, outside the runs already found. */
export function detectCostlyRepeats(
  timeline: SessionTimeline,
  t: ProblemThresholds,
  found: ReadonlySet<string>,
): ProblemInstance[] {
  const { calls } = timeline;
  const out: ProblemInstance[] = [];
  let i = 0;
  while (i < calls.length) {
    const start = calls[i]!;
    let j = i;
    while (j + 1 < calls.length) {
      const prev = calls[j]!;
      const next = calls[j + 1]!;
      if (
        next.toolId !== start.toolId ||
        prev.outcome !== "ok" ||
        next.outcome === "error" ||
        prev.tookMs === null ||
        next.at < endOf(prev) ||
        next.at - endOf(prev) > t.repeatGapMs
      )
        break;
      j += 1;
    }
    const run = calls.slice(i, j + 1);
    i = j + 1;
    if (run.length < 2 || run.length >= t.repeatMinCalls) continue;
    if (run.some((call) => found.has(call.eventId))) continue;
    const times = run.flatMap((call) => (call.tookMs === null ? [] : [call.tookMs]));
    if (times.length === 0 || Math.min(...times) < COSTLY_CALL_MS) continue;
    const facts = repeatsOf(run);
    const repeats = facts.sameArgsAfterAnswer as number;
    if (repeats === 0) continue;
    out.push({
      kind: "repeated_call",
      subjectKey: start.toolId,
      toolIds: [start.toolId],
      sessionId: timeline.sessionId,
      startAt: start.at,
      endAt: endOf(run[run.length - 1]!),
      calls: run.length,
      toolMs: times.reduce((total, ms) => total + ms, 0),
      argsBytes: run.reduce((total, call) => total + (call.argsBytes ?? 0), 0),
      eventId: run[run.length - 1]!.eventId,
      eventIds: run.map((call) => call.eventId),
      costUsd: null,
      tokens: 0,
      metrics: {
        maxRun: run.length,
        duplicates: repeats,
        sameSize: 0,
        parallel: 0,
        ...facts,
      },
    });
  }
  return out;
}
