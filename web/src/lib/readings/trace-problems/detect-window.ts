import {
  callsByTool,
  failureRate,
  median,
  proportionZ,
  rankSumZ,
  rejectedWithinMs,
  type ToolBaselines,
} from "./baselines";
import type { ContrastResult } from "./contrast";
import {
  failureChangeDiagnosis,
  latencyChangeDiagnosis,
  type RecoveredPair,
  recoveryDiagnosis,
  segmentDiagnosis,
  siblingsOf,
} from "./diagnosis";
import { fingerprintError } from "./fingerprint";
import { stepFirstRates } from "./target";
import { DEFAULT_PROBLEM_THRESHOLDS, type ProblemThresholds } from "./thresholds";
import { costBetween, tokensBetween } from "./timeline";
import type { ProblemInstance, ProblemMetric, SessionTimeline, ToolCall } from "./types";

/**
 * The detectors that read the whole window, each against a control, so what
 * they report is a difference and never a level:
 *
 * - recovery path: a tool fails, the agent runs the same few other tools, and
 *   the tool then works. Kept only when those tools follow its failures far
 *   more often than its successes: the detour is the failure's doing.
 * - segment outlier: a tool fails far more often in one harness or agent than
 *   in the others of the same project.
 * - change point: from one day on, a tool fails far more often, or the session
 *   waits on it far longer, than before that day.
 *
 * Window-wide facts (the rates, the control, the day) are the same for every
 * occurrence, so they come back apart, by issue id, to be set on the issue
 * once it is added up. Pure.
 */

export interface WindowFindings {
  instances: ProblemInstance[];
  /** `<kind>:<subject>` to the facts of the whole window. */
  facts: Map<string, Record<string, ProblemMetric>>;
  /** `<kind>:<subject>` to the search for its cause, where the detector made one (`contrast.ts`). */
  causes?: Map<string, ContrastResult>;
  /** `<kind>:<subject>` to what else that search counted, kept with the cause (`IssueCauseReading.facts`). */
  causeFacts?: Map<string, Record<string, ProblemMetric>>;
}

const DAY_MS = 86_400_000;
const sumOf = (values: readonly (number | null)[]): number =>
  values.reduce<number>((total, value) => total + (value ?? 0), 0);
const round = (value: number, places = 4): number =>
  Math.round(value * 10 ** places) / 10 ** places;

function occurrence(
  timeline: SessionTimeline,
  calls: readonly ToolCall[],
  fields: Pick<ProblemInstance, "kind" | "subjectKey" | "toolIds" | "metrics"> &
    Partial<Pick<ProblemInstance, "error">>,
): ProblemInstance {
  const ordered = [...calls].sort((a, b) => a.at - b.at);
  const startAt = ordered[0]!.at;
  const endAt = ordered[ordered.length - 1]!.at;
  const argsBytes = sumOf(ordered.map((call) => call.argsBytes));
  return {
    sessionId: timeline.sessionId,
    startAt,
    endAt,
    calls: ordered.length,
    toolMs: sumOf(ordered.map((call) => call.tookMs)),
    argsBytes,
    eventId: ordered[ordered.length - 1]!.eventId,
    eventIds: ordered.map((call) => call.eventId),
    costUsd: costBetween(timeline, startAt, endAt),
    tokens: tokensBetween(timeline, startAt, endAt, argsBytes),
    ...fields,
  };
}

/** The other tools between a call and the next call of the same tool, at most `max` of them; null when the tool is not called again within them. */
function untilNext(
  calls: readonly ToolCall[],
  index: number,
  max: number,
): { between: ToolCall[]; next: ToolCall } | null {
  const toolId = calls[index]!.toolId;
  const between: ToolCall[] = [];
  for (let j = index + 1; j < calls.length; j += 1) {
    const call = calls[j]!;
    if (call.toolId === toolId) return { between, next: call };
    between.push(call);
    if (between.length > max) return null;
  }
  return null;
}

const endOf = (call: ToolCall): number => call.at + (call.tookMs ?? 0);

/** Every step of the detour worked, and each started once the one before it had ended. */
function sequentialAndWorked(
  failed: ToolCall,
  between: readonly ToolCall[],
  next: ToolCall,
): boolean {
  let last = endOf(failed);
  for (const call of between) {
    if (call.outcome !== "ok" || call.at < last) return false;
    last = endOf(call);
  }
  return next.at >= last;
}

/** The tools of a detour, each once, in the order the agent first ran them. */
const detourOf = (between: readonly ToolCall[]): string[] => [
  ...new Set(between.map((call) => call.toolId)),
];

export function detectRecoveryPaths(
  timelines: readonly SessionTimeline[],
  baselines: ToolBaselines,
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
): WindowFindings {
  const instances: ProblemInstance[] = [];
  // After each success of a tool, which other tools ran before its next call: the control.
  const afterOk = new Map<string, { calls: number; followers: Set<string>[] }>();
  const pairsOf = new Map<string, RecoveredPair[]>();
  for (const timeline of timelines) {
    const { calls } = timeline;
    calls.forEach((call, index) => {
      if (call.outcome !== "ok") return;
      const control = afterOk.get(call.toolId) ?? { calls: 0, followers: [] };
      afterOk.set(call.toolId, control);
      control.calls += 1;
      const span = untilNext(calls, index, t.recoveryMaxDetour);
      if (span && span.between.length > 0)
        control.followers.push(new Set(span.between.map((other) => other.toolId)));
    });
    calls.forEach((call, index) => {
      if (call.outcome !== "error") return;
      const span = untilNext(calls, index, t.recoveryMaxDetour);
      if (!span || span.between.length === 0 || span.next.outcome !== "ok") return;
      // A detour is steps that worked, one after another: a burst fired at once, or a step that failed
      // too, gave the agent nothing, and the call that then worked was the agent changing its own arguments.
      if (!sequentialAndWorked(call, span.between, span.next)) return;
      const detour = detourOf(span.between);
      const error = fingerprintError(call.error);
      const subjectKey = `${call.toolId}|${detour.join(">")}`;
      const pairs = pairsOf.get(subjectKey);
      if (pairs) pairs.push({ failed: call, worked: span.next });
      else pairsOf.set(subjectKey, [{ failed: call, worked: span.next }]);
      instances.push(
        occurrence(timeline, [call, ...span.between, span.next], {
          kind: "recovery_path",
          subjectKey,
          toolIds: [call.toolId, ...detour],
          metrics: {
            detourCalls: span.between.length,
            detourWaitedMs: sumOf(span.between.map((other) => other.waitedMs)),
            maxDetourCalls: span.between.length,
            errorTemplate: error.template,
          },
        }),
      );
    });
  }
  const facts = new Map<string, Record<string, ProblemMetric>>();
  const bySubject = new Map<string, ProblemInstance[]>();
  for (const instance of instances) {
    const list = bySubject.get(instance.subjectKey);
    if (list) list.push(instance);
    else bySubject.set(instance.subjectKey, [instance]);
  }
  for (const [subjectKey, list] of bySubject) {
    const toolId = list[0]!.toolIds[0]!;
    const detour = list[0]!.toolIds.slice(1);
    const stats = baselines.byTool.get(toolId);
    const control = afterOk.get(toolId) ?? { calls: 0, followers: [] };
    const withDetour = control.followers.filter((followers) =>
      detour.every((other) => followers.has(other)),
    ).length;
    const failures = stats?.failures ?? list.length;
    const afterFailure = list.length / Math.max(1, failures);
    // With no success followed by the detour, the control rate is taken as half a call, so the lift stays finite.
    const afterSuccess = control.calls > 0 ? Math.max(withDetour, 0.5) / control.calls : 1;
    facts.set(`recovery_path:${subjectKey}`, {
      toolFailures: failures,
      toolOkCalls: control.calls,
      afterFailureShare: round(afterFailure),
      afterSuccessShare: round(withDetour / Math.max(1, control.calls)),
      lift: round(afterFailure / afterSuccess, 2),
      ...recoveryDiagnosis(
        toolId,
        detour,
        pairsOf.get(subjectKey) ?? [],
        rejectedWithinMs(stats, t.fastRejectMs) ?? t.fastRejectMs,
      ),
      ...((): Record<string, ProblemMetric> => {
        // The step to do first: the tool's own server's step when there is one, else every detour tool.
        const siblings = siblingsOf(toolId, detour);
        // The control a detour's fix is proven on: the tool's calls where the step had already worked in the session, against its calls where it had not.
        const first = stepFirstRates(timelines, toolId, siblings.length > 0 ? siblings : detour);
        return {
          stepFirstCalls: first.withCalls,
          stepFirstRate: round(first.withFailures / Math.max(1, first.withCalls)),
          withoutStepCalls: first.withoutCalls,
          withoutStepRate: round(first.withoutFailures / Math.max(1, first.withoutCalls)),
        };
      })(),
    });
  }
  return { instances, facts };
}

export function detectSegmentOutliers(
  timelines: readonly SessionTimeline[],
  baselines: ToolBaselines,
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
): WindowFindings {
  const instances: ProblemInstance[] = [];
  const facts = new Map<string, Record<string, ProblemMetric>>();
  const segmentsOf = new Map<string, string[]>();
  for (const key of baselines.bySegment.keys()) {
    const cut = key.lastIndexOf("|");
    const toolId = key.slice(0, cut);
    const list = segmentsOf.get(toolId);
    if (list) list.push(key.slice(cut + 1));
    else segmentsOf.set(toolId, [key.slice(cut + 1)]);
  }
  // Each session's failure rate of each tool in its segment: calls of one session are not independent, so the segment must stand out session by session too.
  const sessionRates = new Map<string, number[]>();
  for (const timeline of timelines) {
    const per = new Map<string, { finished: number; failures: number }>();
    for (const call of timeline.calls) {
      if (!call.segment || call.outcome === "unfinished") continue;
      const key = `${call.toolId}|${call.segment}`;
      const entry = per.get(key) ?? { finished: 0, failures: 0 };
      per.set(key, entry);
      entry.finished += 1;
      if (call.outcome === "error") entry.failures += 1;
    }
    for (const [key, entry] of per) {
      const list = sessionRates.get(key);
      if (list) list.push(entry.failures / entry.finished);
      else sessionRates.set(key, [entry.failures / entry.finished]);
    }
  }
  const flagged = new Set<string>();
  for (const [toolId, segments] of segmentsOf) {
    const enough = segments.filter(
      (segment) => baselines.bySegment.get(`${toolId}|${segment}`)!.finished >= t.segmentMinCalls,
    );
    if (enough.length < 2) continue;
    for (const segment of enough) {
      const own = baselines.bySegment.get(`${toolId}|${segment}`)!;
      const others = enough
        .filter((other) => other !== segment)
        .map((other) => baselines.bySegment.get(`${toolId}|${other}`)!);
      const rest = {
        finished: sumOf(others.map((stats) => stats.finished)),
        failures: sumOf(others.map((stats) => stats.failures)),
      };
      const rate = failureRate(own);
      const otherRate = failureRate(rest);
      const z = proportionZ(own.failures, own.finished, rest.failures, rest.finished);
      if (
        z < t.segmentMinZ ||
        rate - otherRate < t.segmentMinGap ||
        rate < t.segmentMinRatio * otherRate
      )
        continue;
      const ownSessions = sessionRates.get(`${toolId}|${segment}`) ?? [];
      const otherSessions = enough
        .filter((other) => other !== segment)
        .flatMap((other) => sessionRates.get(`${toolId}|${other}`) ?? []);
      const sessionT = welchT(ownSessions, otherSessions);
      if (sessionT < t.segmentMinZ) continue;
      const subjectKey = `${toolId}|${segment}`;
      flagged.add(subjectKey);
      facts.set(`segment_outlier:${subjectKey}`, {
        segment,
        otherSegments: enough.filter((other) => other !== segment).join(", "),
        segmentCalls: own.finished,
        segmentFailures: own.failures,
        otherCalls: rest.finished,
        otherFailures: rest.failures,
        rate: round(rate),
        otherRate: round(otherRate),
        z: round(z, 1),
        sessionT: round(sessionT, 1),
        excessFailures: Math.round(own.failures - own.finished * otherRate),
      });
    }
  }
  if (flagged.size === 0) return { instances, facts };
  // The calls of each flagged tool, by segment and outcome, for what its failures say against the others.
  const flaggedTools = new Set([...flagged].map((key) => key.slice(0, key.lastIndexOf("|"))));
  const callsOf = new Map<string, ToolCall[]>();
  for (const timeline of timelines) {
    for (const call of timeline.calls) {
      if (!call.segment || !flaggedTools.has(call.toolId) || call.outcome === "unfinished")
        continue;
      const key = `${call.toolId}|${call.segment}|${call.outcome}`;
      const list = callsOf.get(key);
      if (list) list.push(call);
      else callsOf.set(key, [call]);
    }
  }
  for (const subjectKey of flagged) {
    const cut = subjectKey.lastIndexOf("|");
    const toolId = subjectKey.slice(0, cut);
    const segment = subjectKey.slice(cut + 1);
    const others = String(facts.get(`segment_outlier:${subjectKey}`)!.otherSegments).split(", ");
    const pick = (segments: readonly string[], outcome: string) =>
      segments.flatMap((one) => callsOf.get(`${toolId}|${one}|${outcome}`) ?? []);
    const bound = rejectedWithinMs(baselines.byTool.get(toolId), t.fastRejectMs) ?? t.fastRejectMs;
    // The tool's part of each side's work: far apart, the segment uses it for other work, and the others are no control.
    const own = baselines.bySegment.get(subjectKey)!.calls;
    const otherCalls = others.reduce(
      (total, one) => total + (baselines.bySegment.get(`${toolId}|${one}`)?.calls ?? 0),
      0,
    );
    const ownAll = baselines.segmentCalls.get(segment) ?? 0;
    const othersAll = others.reduce(
      (total, one) => total + (baselines.segmentCalls.get(one) ?? 0),
      0,
    );
    Object.assign(facts.get(`segment_outlier:${subjectKey}`)!, {
      ...segmentDiagnosis(
        pick([segment], "error"),
        pick(others, "error"),
        pick(others, "ok"),
        bound,
      ),
      toolShare: round(own / Math.max(1, ownAll)),
      otherToolShare: round(otherCalls / Math.max(1, othersAll)),
    });
  }
  for (const timeline of timelines) {
    const failed = new Map<string, ToolCall[]>();
    for (const call of timeline.calls) {
      if (call.outcome !== "error" || !call.segment) continue;
      const key = `${call.toolId}|${call.segment}`;
      if (!flagged.has(key)) continue;
      const list = failed.get(key);
      if (list) list.push(call);
      else failed.set(key, [call]);
    }
    for (const [subjectKey, calls] of failed) {
      // Whether the tool's next call in the session, after each failure, worked: the corrected arguments.
      const nextWorked = calls.filter((call) => {
        const index = timeline.calls.indexOf(call);
        const next = timeline.calls
          .slice(index + 1, index + 1 + t.recoveryLookahead)
          .find((other) => other.toolId === call.toolId);
        return next?.outcome === "ok";
      }).length;
      instances.push(
        occurrence(timeline, calls, {
          kind: "segment_outlier",
          subjectKey,
          toolIds: [calls[0]!.toolId],
          metrics: { failures: calls.length, nextWorked },
        }),
      );
    }
  }
  // The others are a control only for the same work: a segment without tools the others use does that work with
  // the ones it has. The share of the others' calls on tools this segment never calls says how much.
  const toolsOf = new Map<string, Set<string>>();
  const callsOfTool = new Map<string, Map<string, number>>();
  for (const timeline of timelines) {
    for (const call of timeline.calls) {
      if (!call.segment) continue;
      (toolsOf.get(call.segment) ?? toolsOf.set(call.segment, new Set()).get(call.segment)!).add(
        call.toolId,
      );
      const counts =
        callsOfTool.get(call.segment) ??
        callsOfTool.set(call.segment, new Map()).get(call.segment)!;
      counts.set(call.toolId, (counts.get(call.toolId) ?? 0) + 1);
    }
  }
  for (const subjectKey of flagged) {
    const fact = facts.get(`segment_outlier:${subjectKey}`)!;
    const segment = String(fact.segment);
    const own = toolsOf.get(segment) ?? new Set<string>();
    let missing = 0;
    let all = 0;
    for (const other of String(fact.otherSegments).split(", ")) {
      for (const [toolId, calls] of callsOfTool.get(other) ?? []) {
        all += calls;
        if (!own.has(toolId)) missing += calls;
      }
    }
    fact.missingToolsShare = round(missing / Math.max(1, all));
  }
  return { instances, facts };
}

/** How far the first sample's mean sits above the second's, in Welch standard errors; 0 when either has fewer than two values or neither varies. */
export function welchT(a: readonly number[], b: readonly number[]): number {
  if (a.length < 2 || b.length < 2) return 0;
  const mean = (values: readonly number[]) =>
    values.reduce((total, value) => total + value, 0) / values.length;
  const variance = (values: readonly number[], m: number) =>
    values.reduce((total, value) => total + (value - m) ** 2, 0) / (values.length - 1);
  const ma = mean(a);
  const mb = mean(b);
  const se = Math.sqrt(variance(a, ma) / a.length + variance(b, mb) / b.length);
  if (se === 0)
    return ma === mb ? 0 : ma > mb ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  return (ma - mb) / se;
}

interface Day {
  /** Index of the day's first call. */
  start: number;
  finished: number;
  failures: number;
  /** Median waited time of the day's calls; null when none says. */
  medianMs: number | null;
}

interface Split {
  at: number;
  score: number;
  facts: Record<string, ProblemMetric>;
  /** The calls after the split that are the change: failed ones, or ones over the level before. */
  marked: { call: ToolCall; sessionId: string; excessMs: number }[];
}

/** The UTC days the calls fall on, each day's first index into them. */
function dayStarts(calls: readonly { call: ToolCall }[]): number[] {
  const out: number[] = [];
  let day = -1;
  calls.forEach(({ call }, index) => {
    const d = Math.floor(call.at / DAY_MS);
    if (d !== day) {
      out.push(index);
      day = d;
    }
  });
  return out;
}

/** A slowdown read on its medians alone, with coverage: calls on each side, the rank test's z, and days with calls before it. */
const MEDIAN_TEST = { minCalls: 10, minZ: 3, minDaysBefore: 2 } as const;

export function detectChangePoints(
  timelines: readonly SessionTimeline[],
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
  baselines?: ToolBaselines,
  /** Tools whose time is a wait or a sub-agent's work (`waits.ts`): never read as slower. Their failures are read as before. */
  untimed?: ReadonlySet<string>,
  /**
   * With coverage (`sessionIssueCoverage`), a tool that became slower is also
   * read on fewer calls: the medians before and after differ by a rank test,
   * with no floor of calls a day. Failures are read as before.
   */
  coverage = false,
): WindowFindings {
  const instances: ProblemInstance[] = [];
  const facts = new Map<string, Record<string, ProblemMetric>>();
  const timelineOf = new Map(timelines.map((timeline) => [timeline.sessionId, timeline]));
  for (const [toolId, all] of callsByTool(timelines)) {
    const finished = all.filter(({ call }) => call.outcome !== "unfinished");
    const minCalls = coverage ? MEDIAN_TEST.minCalls : t.changeMinCalls;
    if (finished.length < 2 * minCalls) continue;
    const starts = dayStarts(finished);
    if (starts.length < 1 + t.changeMinDaysAfter) continue;
    const days: Day[] = starts.map((start, index) => {
      const calls = finished.slice(start, starts[index + 1] ?? finished.length);
      return {
        start,
        finished: calls.length,
        failures: calls.filter(({ call }) => call.outcome === "error").length,
        medianMs: median(
          calls.flatMap(({ call }) => (call.waitedMs === null ? [] : [call.waitedMs])),
        ),
      };
    });
    let failures: Split | null = null;
    let latency: Split | null = null;
    for (let s = 1; s < starts.length; s += 1) {
      const cut = starts[s]!;
      const daysAfter = starts.length - s;
      if (cut < minCalls || finished.length - cut < minCalls || daysAfter < t.changeMinDaysAfter)
        continue;
      // The split the rules have always read; with coverage, a slowdown is also read on fewer calls.
      const strict = cut >= t.changeMinCalls && finished.length - cut >= t.changeMinCalls;
      const before = finished.slice(0, cut);
      const after = finished.slice(cut);
      const at = Math.floor(after[0]!.call.at / DAY_MS) * DAY_MS;
      // The second half of what follows must still show it: a one-day spike is a burst, not a change.
      const late = after.slice(Math.floor(after.length / 2));
      // Calls of one day and one session hang together: a change must also hold day by day. The full
      // days after it (a full day has enough calls) must rank above the full days before it, as days.
      const fullBefore = days.slice(0, s).filter((d) => d.finished >= t.changeMinDayCalls);
      const fullAfter = days.slice(s).filter((d) => d.finished >= t.changeMinDayCalls);
      const dayRule =
        fullBefore.length >= t.changeMinDaysBefore && fullAfter.length >= t.changeMinDaysAfter;
      const dayRateZ = rankSumZ(
        fullAfter.map((d) => d.failures / d.finished),
        fullBefore.map((d) => d.failures / d.finished),
      );
      const daysMsBefore = fullBefore.flatMap((d) => (d.medianMs === null ? [] : [d.medianMs]));
      const daysMsAfter = fullAfter.flatMap((d) => (d.medianMs === null ? [] : [d.medianMs]));
      const dayMsZ = rankSumZ(daysMsAfter, daysMsBefore);

      const failedBefore = before.filter(({ call }) => call.outcome === "error").length;
      const failedAfter = after.filter(({ call }) => call.outcome === "error").length;
      const rateBefore = failedBefore / before.length;
      const rateAfter = failedAfter / after.length;
      const rateLate = late.filter(({ call }) => call.outcome === "error").length / late.length;
      const z = proportionZ(failedAfter, after.length, failedBefore, before.length);
      if (
        strict &&
        z >= t.changeMinZ &&
        rateAfter - rateBefore >= t.segmentMinGap &&
        rateAfter >= t.changeMinRatio * rateBefore &&
        rateLate >= (rateBefore + rateAfter) / 2 &&
        dayRule &&
        dayRateZ >= t.changeMinDayZ &&
        (!failures || z > failures.score)
      ) {
        failures = {
          at,
          score: z,
          facts: {
            ...failureChangeDiagnosis(
              before.map(({ call }) => call),
              after.map(({ call }) => call),
              rejectedWithinMs(baselines?.byTool.get(toolId), t.fastRejectMs) ?? t.fastRejectMs,
            ),
            measure: "failures",
            since: at,
            before: round(rateBefore),
            after: round(rateAfter),
            beforeCalls: before.length,
            afterCalls: after.length,
            z: round(z, 1),
            dayZ: round(dayRateZ, 1),
            daysBefore: fullBefore.length,
            daysAfter: fullAfter.length,
            excessFailures: Math.round(failedAfter - after.length * rateBefore),
          },
          marked: after
            .filter(({ call }) => call.outcome === "error")
            .map((entry) => ({ ...entry, excessMs: 0 })),
        };
      }

      if (untimed?.has(toolId)) continue;
      const waitedBefore = before.flatMap(({ call }) =>
        call.waitedMs === null ? [] : [call.waitedMs],
      );
      const waitedAfter = after.flatMap(({ call }) =>
        call.waitedMs === null ? [] : [call.waitedMs],
      );
      if (waitedBefore.length < minCalls || waitedAfter.length < minCalls) continue;
      const medianBefore = median(waitedBefore)!;
      const medianAfter = median(waitedAfter)!;
      const medianLate =
        median(late.flatMap(({ call }) => (call.waitedMs === null ? [] : [call.waitedMs]))) ?? 0;
      const ratio = medianBefore > 0 ? medianAfter / medianBefore : Number.POSITIVE_INFINITY;
      const zMs = rankSumZ(waitedAfter, waitedBefore);
      const shared =
        ratio >= t.changeMinRatio &&
        medianAfter >= t.changeLatencyFloorMs &&
        medianLate >= Math.max(medianBefore, 1) * Math.sqrt(t.changeMinRatio);
      const byDays =
        strict &&
        waitedBefore.length >= t.changeMinCalls &&
        waitedAfter.length >= t.changeMinCalls &&
        zMs >= t.changeMinZ &&
        dayRule &&
        dayMsZ >= t.changeMinDayZ;
      // At least two days before the change: one day is no level to compare with.
      const byMedians = coverage && s >= MEDIAN_TEST.minDaysBefore && zMs >= MEDIAN_TEST.minZ;
      if (shared && (byDays || byMedians) && (!latency || zMs > latency.score)) {
        // What is over the tool's mean before the change: the time the change added.
        const meanBefore = waitedBefore.reduce((total, ms) => total + ms, 0) / waitedBefore.length;
        const marked = after
          .filter(
            ({ call }) => call.waitedMs !== null && call.waitedMs > medianBefore * t.changeMinRatio,
          )
          .map((entry) => ({
            ...entry,
            excessMs: Math.max(0, (entry.call.waitedMs ?? 0) - meanBefore),
          }));
        latency = {
          at,
          score: zMs,
          facts: {
            ...latencyChangeDiagnosis(
              before.map(({ call }) => call),
              after.map(({ call }) => call),
            ),
            measure: "latency",
            since: at,
            before: medianBefore,
            after: medianAfter,
            beforeCalls: waitedBefore.length,
            afterCalls: waitedAfter.length,
            z: round(zMs, 1),
            dayZ: round(dayMsZ, 1),
            daysBefore: fullBefore.length,
            daysAfter: fullAfter.length,
            excessMs: Math.max(0, Math.round(sumOf(waitedAfter) - waitedAfter.length * meanBefore)),
            ...(byDays ? {} : { readBy: "medians" }),
          },
          marked,
        };
      }
    }
    for (const split of [failures, latency]) {
      if (!split || split.marked.length === 0) continue;
      const subjectKey = `${toolId}|${String(split.facts.measure)}`;
      facts.set(`change_point:${subjectKey}`, split.facts);
      const bySession = new Map<string, typeof split.marked>();
      for (const entry of split.marked) {
        const list = bySession.get(entry.sessionId);
        if (list) list.push(entry);
        else bySession.set(entry.sessionId, [entry]);
      }
      for (const [sessionId, entries] of bySession) {
        instances.push(
          occurrence(
            timelineOf.get(sessionId)!,
            entries.map((entry) => entry.call),
            {
              kind: "change_point",
              subjectKey,
              toolIds: [toolId],
              metrics: {
                changed: entries.length,
                sessionExcessMs: sumOf(entries.map((entry) => entry.excessMs)),
              },
            },
          ),
        );
      }
    }
  }
  return { instances, facts };
}

/** Every window detector. */
export function detectInWindow(
  timelines: readonly SessionTimeline[],
  baselines: ToolBaselines,
  t: ProblemThresholds = DEFAULT_PROBLEM_THRESHOLDS,
  untimed?: ReadonlySet<string>,
  coverage = false,
): WindowFindings {
  const parts = [
    detectRecoveryPaths(timelines, baselines, t),
    detectSegmentOutliers(timelines, baselines, t),
    detectChangePoints(timelines, t, baselines, untimed, coverage),
  ];
  return {
    instances: parts.flatMap((part) => part.instances),
    facts: new Map(parts.flatMap((part) => [...part.facts])),
  };
}
