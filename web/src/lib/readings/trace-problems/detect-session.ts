import { fingerprintError } from "./fingerprint";
import { DEFAULT_PROBLEM_THRESHOLDS, type ProblemThresholds } from "./thresholds";
import { costBetween, tokensBetween } from "./timeline";
import type { ProblemInstance, SearchStep, SessionTimeline, ToolCall } from "./types";

/**
 * The detectors that read one session at a time: a tool retried while it
 * keeps failing, one tool called over and over, tools run in a circle, slow
 * calls, large arguments, searches in a row and tool names the agent guessed.
 * Pure: a timeline in, occurrences out. Only the slow-call rule looks past the
 * session, for each tool's usual duration ({@link toolMedians}).
 */

const sum = (values: readonly (number | null)[]): number =>
  values.reduce<number>((total, value) => total + (value ?? 0), 0);

function byTool(calls: readonly ToolCall[]): Map<string, ToolCall[]> {
  const out = new Map<string, ToolCall[]>();
  for (const call of calls) {
    const list = out.get(call.toolId);
    if (list) list.push(call);
    else out.set(call.toolId, [call]);
  }
  return out;
}

/** An occurrence made of these calls: its time, tool time, argument bytes and model cost come from them. */
function instanceOf(
  timeline: SessionTimeline,
  calls: readonly ToolCall[],
  fields: Pick<ProblemInstance, "kind" | "subjectKey" | "toolIds" | "metrics"> &
    Partial<Pick<ProblemInstance, "error" | "eventId">>,
): ProblemInstance {
  const startAt = calls[0]!.at;
  const endAt = calls[calls.length - 1]!.at;
  return {
    sessionId: timeline.sessionId,
    startAt,
    endAt,
    calls: calls.length,
    toolMs: sum(calls.map((call) => call.tookMs)),
    argsBytes: sum(calls.map((call) => call.argsBytes)),
    eventId: calls[calls.length - 1]!.eventId,
    eventIds: calls.map((call) => call.eventId),
    costUsd: costBetween(timeline, startAt, endAt),
    tokens: tokensBetween(timeline, startAt, endAt, sum(calls.map((call) => call.argsBytes))),
    ...fields,
  };
}

/**
 * Retrying while failing: one tool failing several times in a row, each
 * failure soon after the last. Other tools may run between; a success of the
 * tool ends the run, and a call that never finished is not counted either way.
 */
export function detectRetries(
  timeline: SessionTimeline,
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
): ProblemInstance[] {
  const out: ProblemInstance[] = [];
  for (const [toolId, all] of byTool(timeline.calls)) {
    const calls = all.filter((call) => call.outcome !== "unfinished");
    let i = 0;
    while (i < calls.length) {
      if (calls[i]!.outcome !== "error") {
        i += 1;
        continue;
      }
      let j = i;
      while (
        j + 1 < calls.length &&
        calls[j + 1]!.outcome === "error" &&
        calls[j + 1]!.at - calls[j]!.at <= t.retryGapMs
      )
        j += 1;
      const run = calls.slice(i, j + 1);
      if (run.length >= t.retryMinFailures) {
        const error = fingerprintError(run[0]!.error);
        out.push(
          instanceOf(timeline, run, {
            kind: "retry_while_failing",
            subjectKey: `${toolId}|${error.key}`,
            toolIds: [toolId],
            error,
            // Whether the tool's next call worked: the agent got past it.
            metrics: {
              failures: run.length,
              maxFailures: run.length,
              recovered: calls[j + 1]?.outcome === "ok" ? 1 : 0,
            },
          }),
        );
      }
      i = j + 1;
    }
  }
  return out;
}

/**
 * Repeated call: one tool many times in a row, none of them failing, each soon
 * after the last. With an argument hash the calls that repeat an earlier hash
 * are duplicates; with only a size they are counted as the same size, which is
 * a hint and never proof.
 */
export function detectRepeatedCalls(
  timeline: SessionTimeline,
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
): ProblemInstance[] {
  const { calls } = timeline;
  const out: ProblemInstance[] = [];
  let i = 0;
  while (i < calls.length) {
    if (calls[i]!.outcome === "error") {
      i += 1;
      continue;
    }
    let j = i;
    while (
      j + 1 < calls.length &&
      calls[j + 1]!.toolId === calls[i]!.toolId &&
      calls[j + 1]!.outcome !== "error" &&
      calls[j + 1]!.at - calls[j]!.at <= t.repeatGapMs
    )
      j += 1;
    const all = calls.slice(i, j + 1);
    // A call that starts before an earlier one has finished runs beside it: fanning out in
    // parallel is one step of the agent's, not a repeat, so only calls made one after another
    // count. The latest end so far is the bound: a short call can end inside a long one.
    let latestEnd = Number.NEGATIVE_INFINITY;
    const run = all.filter((call) => {
      const after = call.at >= latestEnd;
      latestEnd = Math.max(latestEnd, call.at + (call.tookMs ?? 0));
      return after;
    });
    if (run.length >= t.repeatMinCalls) {
      const seen = new Set<string>();
      let duplicates = 0;
      let sameSize = 0;
      for (const call of run) {
        if (call.argsKey === null) continue;
        if (seen.has(call.argsKey)) {
          if (call.argsExact) duplicates += 1;
          else sameSize += 1;
        }
        seen.add(call.argsKey);
      }
      const toolId = run[0]!.toolId;
      out.push(
        instanceOf(timeline, run, {
          kind: "repeated_call",
          subjectKey: toolId,
          toolIds: [toolId],
          metrics: { maxRun: run.length, duplicates, sameSize, parallel: all.length - run.length },
        }),
      );
    }
    i = j + 1;
  }
  return out;
}

/** The rotation of a circle that sorts first, so A then B and B then A are one subject. */
function canonicalCircle(tools: readonly string[]): string[] {
  let best = [...tools];
  for (let shift = 1; shift < tools.length; shift += 1) {
    const rotated = [...tools.slice(shift), ...tools.slice(0, shift)];
    if (rotated.join("\u0000") < best.join("\u0000")) best = rotated;
  }
  return best;
}

/** Going in circles: the same two or three different tools run in the same order again and again. */
export function detectCallCircles(
  timeline: SessionTimeline,
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
): ProblemInstance[] {
  const { calls } = timeline;
  const out: ProblemInstance[] = [];
  let i = 0;
  while (i < calls.length) {
    let matched = 0;
    for (const period of [2, 3]) {
      const pattern = calls.slice(i, i + period).map((call) => call.toolId);
      if (pattern.length < period || new Set(pattern).size < period) continue;
      let repeats = 1;
      while (
        pattern.every((toolId, offset) => calls[i + repeats * period + offset]?.toolId === toolId)
      )
        repeats += 1;
      if (repeats < t.cycleMinRepeats) continue;
      const circle = calls.slice(i, i + repeats * period);
      const tools = canonicalCircle(pattern);
      out.push(
        instanceOf(timeline, circle, {
          kind: "call_circle",
          subjectKey: tools.join(">"),
          toolIds: tools,
          metrics: {
            repeats,
            maxRepeats: repeats,
            errors: circle.filter((call) => call.outcome === "error").length,
          },
        }),
      );
      matched = repeats * period;
      break;
    }
    i += matched > 0 ? matched : 1;
  }
  return out;
}

/**
 * Each tool's usual duration over every session given: the median of its
 * finished calls (the lower of the two middle ones), for the tools with enough
 * calls to have one.
 */
export function toolMedians(
  timelines: readonly SessionTimeline[],
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
): Map<string, number> {
  const durations = new Map<string, number[]>();
  for (const { calls } of timelines) {
    for (const call of calls) {
      if (call.tookMs === null) continue;
      const list = durations.get(call.toolId);
      if (list) list.push(call.tookMs);
      else durations.set(call.toolId, [call.tookMs]);
    }
  }
  const out = new Map<string, number>();
  for (const [toolId, values] of durations) {
    if (values.length < t.slowMinToolCalls) continue;
    values.sort((a, b) => a - b);
    out.set(toolId, values[Math.floor((values.length - 1) / 2)]!);
  }
  return out;
}

/**
 * Slow calls, per tool: a call over the limit whatever the tool, or far over
 * its own tool's usual duration (and over a floor, so a fast tool's blip is
 * not one). `medians` comes from {@link toolMedians} over the whole window.
 */
export function detectSlowCalls(
  timeline: SessionTimeline,
  medians: ReadonlyMap<string, number>,
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
): ProblemInstance[] {
  const out: ProblemInstance[] = [];
  for (const [toolId, calls] of byTool(timeline.calls)) {
    const typical = medians.get(toolId) ?? null;
    const overLimit = calls.filter((call) => call.tookMs !== null && call.tookMs > t.slowCallMs);
    const overTypical = calls.filter(
      (call) =>
        call.tookMs !== null &&
        call.tookMs <= t.slowCallMs &&
        typical !== null &&
        call.tookMs > t.slowRelativeFloorMs &&
        call.tookMs >= t.slowMedianMultiple * typical,
    );
    const slow = calls.filter((call) => overLimit.includes(call) || overTypical.includes(call));
    if (slow.length === 0) continue;
    const slowest = slow.reduce((worst, call) =>
      (call.tookMs ?? 0) > (worst.tookMs ?? 0) ? call : worst,
    );
    out.push(
      instanceOf(timeline, slow, {
        kind: "slow_call",
        subjectKey: toolId,
        toolIds: [toolId],
        eventId: slowest.eventId,
        metrics: {
          maxMs: slowest.tookMs ?? 0,
          maxTypicalMs: typical,
          overLimit: overLimit.length,
          overTypical: overTypical.length,
        },
      }),
    );
  }
  return out;
}

/** Large arguments, per tool: every call past the size, where each one after the first sends them again. */
export function detectLargeArguments(
  timeline: SessionTimeline,
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
): ProblemInstance[] {
  const out: ProblemInstance[] = [];
  for (const [toolId, calls] of byTool(timeline.calls)) {
    const large = calls.filter((call) => (call.argsBytes ?? 0) > t.largeArgsBytes);
    if (large.length === 0) continue;
    const largest = large.reduce((worst, call) =>
      (call.argsBytes ?? 0) > (worst.argsBytes ?? 0) ? call : worst,
    );
    out.push(
      instanceOf(timeline, large, {
        kind: "large_arguments",
        subjectKey: toolId,
        toolIds: [toolId],
        eventId: largest.eventId,
        metrics: { maxBytes: largest.argsBytes ?? 0, resent: large.length - 1 },
      }),
    );
  }
  return out;
}

/** A search run: several searches in a row with no call between, and whether a call ever followed. */
export function detectSearchRuns(
  timeline: SessionTimeline,
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
): ProblemInstance[] {
  const { steps } = timeline;
  const out: ProblemInstance[] = [];
  let i = 0;
  while (i < steps.length) {
    if (steps[i]!.kind !== "search") {
      i += 1;
      continue;
    }
    let j = i;
    while (j + 1 < steps.length && steps[j + 1]!.kind === "search") j += 1;
    const searches = steps
      .slice(i, j + 1)
      .flatMap((step): SearchStep[] => (step.kind === "search" ? [step.search] : []));
    if (searches.length >= t.searchRunMinSearches) {
      const startAt = searches[0]!.at;
      const endAt = searches[searches.length - 1]!.at;
      out.push({
        kind: "search_run",
        subjectKey: "search",
        toolIds: [],
        sessionId: timeline.sessionId,
        startAt,
        endAt,
        calls: searches.length,
        toolMs: 0,
        argsBytes: 0,
        eventId: searches[searches.length - 1]!.eventId,
        eventIds: searches.map((search) => search.eventId),
        costUsd: costBetween(timeline, startAt, endAt),
        tokens: tokensBetween(timeline, startAt, endAt, 0),
        metrics: { maxSearches: searches.length, endedWithoutCall: j + 1 >= steps.length ? 1 : 0 },
      });
    }
    i = j + 1;
  }
  return out;
}

/** Guessed tool name: the agent asked for a name it does not have and another tool ran in its place. */
export function detectGuessedTools(timeline: SessionTimeline): ProblemInstance[] {
  const byPair = new Map<string, ToolCall[]>();
  for (const call of timeline.calls) {
    if (!call.requestedToolId || call.requestedToolId === call.toolId) continue;
    const key = `${call.requestedToolId}>${call.toolId}`;
    const list = byPair.get(key);
    if (list) list.push(call);
    else byPair.set(key, [call]);
  }
  return [...byPair].map(([key, guessed]) =>
    instanceOf(timeline, guessed, {
      kind: "guessed_tool",
      subjectKey: key,
      toolIds: [guessed[0]!.toolId],
      metrics: {
        requested: guessed[0]!.requestedToolId,
        failed: guessed.filter((call) => call.outcome === "error").length,
      },
    }),
  );
}

/**
 * Ended on a failure: the session's last step is a call that failed, so the
 * agent stopped there. Added up by tool. `endedBefore` leaves out a session
 * whose last call is too recent to say it is over (epoch ms; left out, every
 * session counts, as when one session is read by itself).
 */
export function detectEndedOnFailure(
  timeline: SessionTimeline,
  endedBefore: number = Number.POSITIVE_INFINITY,
): ProblemInstance[] {
  const last = timeline.steps[timeline.steps.length - 1];
  if (!last || last.kind !== "call" || last.call.outcome !== "error" || last.call.at > endedBefore)
    return [];
  const { call } = last;
  return [
    instanceOf(timeline, [call], {
      kind: "ended_on_failure",
      subjectKey: call.toolId,
      toolIds: [call.toolId],
      metrics: { noDetail: fingerprintError(call.error).noDetail ? 1 : 0 },
    }),
  ];
}

/** Every detector of this file over one session. */
export function detectInSession(
  timeline: SessionTimeline,
  medians: ReadonlyMap<string, number>,
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
  /** See {@link detectEndedOnFailure}. */
  endedBefore?: number,
): ProblemInstance[] {
  return [
    ...detectRetries(timeline, t),
    ...detectRepeatedCalls(timeline, t),
    ...detectCallCircles(timeline, t),
    ...detectSlowCalls(timeline, medians, t),
    ...detectLargeArguments(timeline, t),
    ...detectSearchRuns(timeline, t),
    ...detectGuessedTools(timeline),
    ...detectEndedOnFailure(timeline, endedBefore),
  ];
}
