import {
  CAUSE_MIN_RUNS,
  type CauseKind,
  type ContrastResult,
  type ContrastUnit,
  contrast,
  ruledOut,
  type Tally,
  type TestedCause,
} from "./contrast";
import { GROWTH_MIN_CALLS, keepsGrowing, stoppedAtLimit, unitsOf } from "./detect-model";
import { errorGroupId } from "./errors";
import { fingerprintError } from "./fingerprint";
import type { IssueCauseReading, Problem, ProblemMetric, SessionTimeline, ToolCall } from "./types";

/**
 * The cause of each issue a cause is searched for, by `contrast.ts`: the
 * units that have the issue against the units that do not, on the same
 * window. Added beside the issue (`Problem.cause`), never into its metrics,
 * words or evidence: an issue reads as before, with or without a cause.
 *
 * - an error (`error_group`): every call of the tool; the issue is this error.
 *   Candidates: the segment, the release, the tool called just before, the
 *   size of the arguments, the number of calls made before it in the run.
 * - a session that ended on a failure (`ended_on_failure`): the sessions that
 *   called the tool; the issue is ending on its failed call. Candidates: the
 *   number of calls, a tool used, a tool called k times, the segment, the
 *   release.
 * - an answer cut at the output limit (`answer_truncated`): the model calls
 *   that report a finish reason. Candidates: the model, the segment, the
 *   release, the tool called just before, the input size, the number of calls
 *   before it, a tool used before it.
 * - a context that keeps growing (`context_growth`): the runs long enough to
 *   tell. Candidates: a tool used, a tool called k times, the number of calls,
 *   the segment, the model, the release.
 *
 * - a tool that got worse from one day on (`change_point`): not a contrast but
 *   a tie. The release whose first run is within a day of the change, and that
 *   carries most of the tool's calls since, is named; a release that started
 *   on another day, or carries few of them, is ruled out. Without releases sent,
 *   nothing is named and the issue reads as before.
 *
 * "Ended without an answer" carries its own (`detect-run.ts`). Pure.
 */

/** The kinds a cause is searched for here. */
export const CAUSE_SEARCHED: ReadonlySet<Problem["kind"]> = new Set([
  "error_group",
  "ended_on_failure",
  "answer_truncated",
  "context_growth",
  "change_point",
]);

const DAY_MS = 86_400_000;
/** The share of the tool's calls since the change a release must carry to be tied to it. */
export const TIE_MIN_SHARE = 0.5;

/** The release a change is tied to, with every release tested; null where no release is sent. */
function releaseTie(
  problem: Problem,
  timelines: readonly SessionTimeline[],
  releases: ReleaseOf,
): ContrastResult | null {
  const m = problem.metrics;
  if (typeof m.since !== "number") return null;
  const since = m.since;
  const toolId = problem.toolIds[0];
  const firstSeen = new Map<string, number>();
  const after: { release: string; call: ToolCall }[] = [];
  for (const timeline of timelines)
    for (const call of timeline.calls) {
      const release = releaseOfCall(releases, call.traceId);
      if (!release) continue;
      firstSeen.set(release, Math.min(firstSeen.get(release) ?? call.at, call.at));
      if (call.toolId === toolId && call.at >= since && call.outcome !== "unfinished")
        after.push({ release, call });
    }
  if (after.length < CAUSE_MIN_RUNS) return null;
  const worse = (call: ToolCall) =>
    m.measure === "latency"
      ? (call.waitedMs ?? 0) > (typeof m.before === "number" ? m.before : Infinity)
      : call.outcome === "error";
  const hits = after.filter(({ call }) => worse(call)).length;
  const tested: TestedCause[] = [...new Set(after.map(({ release }) => release))]
    .sort()
    .map((release) => {
      const yes: Tally = { hit: 0, runs: 0 };
      const no: Tally = { hit: 0, runs: 0 };
      for (const { release: other, call } of after) {
        const side = other === release ? yes : no;
        side.runs += 1;
        if (worse(call)) side.hit += 1;
      }
      const rateNo = no.runs > 0 ? no.hit / no.runs : 0;
      const rateYes = yes.runs > 0 ? yes.hit / yes.runs : 0;
      const started = firstSeen.get(release)!;
      return {
        kind: "release" as const,
        toolId: null,
        calls: null,
        value: release,
        with: yes,
        without: no,
        lift: no.runs === 0 ? null : rateNo > 0 ? rateYes / rateNo : Number.POSITIVE_INFINITY,
        coverage: hits > 0 ? yes.hit / hits : 0,
        dropped:
          Math.abs(started - since) > DAY_MS
            ? ("other_day" as const)
            : yes.runs < TIE_MIN_SHARE * after.length
              ? ("narrow" as const)
              : null,
      };
    });
  const accepted = tested
    .filter((entry) => entry.dropped === null)
    .sort((a, b) => b.with.runs - a.with.runs)[0];
  for (const entry of tested)
    if (entry.dropped === null && entry !== accepted) entry.dropped = "beaten";
  return {
    cause: accepted
      ? {
          kind: "release",
          toolId: null,
          calls: null,
          value: accepted.value,
          with: accepted.with,
          without: accepted.without,
        }
      : null,
    tested,
  };
}

/** A run's release (`service.version`) by trace id; empty when no run sends one. */
export type ReleaseOf = ReadonlyMap<string, string | null>;

const releaseOfCall = (releases: ReleaseOf, traceId: string | null | undefined) =>
  traceId ? (releases.get(traceId) ?? null) : null;

const count = (calls: readonly ToolCall[]): Map<string, number> => {
  const tools = new Map<string, number>();
  for (const call of calls) tools.set(call.toolId, (tools.get(call.toolId) ?? 0) + 1);
  return tools;
};

/** What a run has called so far, kept as the session is read in time order. */
interface SoFar {
  calls: number;
  last: string | null;
  tools: Map<string, number>;
}

function soFarOf(runs: Map<string, SoFar>, traceId: string | null | undefined): SoFar {
  const key = traceId ?? "";
  const state = runs.get(key) ?? { calls: 0, last: null, tools: new Map<string, number>() };
  runs.set(key, state);
  return state;
}

function called(state: SoFar, call: ToolCall): void {
  state.calls += 1;
  state.last = call.toolId;
  state.tools.set(call.toolId, (state.tools.get(call.toolId) ?? 0) + 1);
}

function errorUnits(problem: Problem, timelines: readonly SessionTimeline[], releases: ReleaseOf) {
  const toolId = problem.toolIds[0];
  const units: ContrastUnit[] = [];
  for (const timeline of timelines) {
    const runs = new Map<string, SoFar>();
    for (const call of [...timeline.calls].sort((a, b) => a.at - b.at)) {
      const state = soFarOf(runs, call.traceId);
      if (call.toolId === toolId && call.outcome !== "unfinished")
        units.push({
          at: call.at,
          hit:
            call.outcome === "error" &&
            errorGroupId(call.toolId, fingerprintError(call.error)) === problem.subjectKey,
          calls: state.calls,
          tools: new Map(),
          segment: call.segment,
          release: releaseOfCall(releases, call.traceId),
          before: state.last,
          input: call.argsBytes,
        });
      called(state, call);
    }
  }
  return units;
}

function endedUnits(problem: Problem, timelines: readonly SessionTimeline[], releases: ReleaseOf) {
  const toolId = problem.toolIds[0];
  return timelines.flatMap((timeline): ContrastUnit[] => {
    const calls = [...timeline.calls].sort((a, b) => a.at - b.at);
    if (!calls.some((call) => call.toolId === toolId)) return [];
    const last = timeline.steps.at(-1);
    return [
      {
        at: calls[0]!.at,
        hit: last?.kind === "call" && last.call.outcome === "error" && last.call.toolId === toolId,
        calls: calls.length,
        tools: count(calls),
        segment: calls.find((call) => call.segment)?.segment ?? null,
        release: releaseOfCall(releases, calls.at(-1)?.traceId),
      },
    ];
  });
}

function truncationUnits(timelines: readonly SessionTimeline[], releases: ReleaseOf) {
  const units: ContrastUnit[] = [];
  for (const timeline of timelines) {
    const segment = timeline.calls.find((call) => call.segment)?.segment ?? null;
    // Model calls and tool calls in time order; a model call before a tool call at the same instant.
    const steps = [
      ...timeline.modelCalls.map((model) => ({ at: model.at, model, call: null })),
      ...timeline.calls.map((call) => ({ at: call.at, model: null, call })),
    ].sort((a, b) => a.at - b.at || Number(a.model === null) - Number(b.model === null));
    const runs = new Map<string, SoFar>();
    for (const step of steps) {
      if (step.call) {
        called(soFarOf(runs, step.call.traceId), step.call);
        continue;
      }
      const model = step.model!;
      if ((model.finishReason?.trim() ?? "") === "") continue;
      const state = soFarOf(runs, model.traceId);
      units.push({
        at: model.at,
        hit: stoppedAtLimit(model),
        calls: state.calls,
        tools: new Map(state.tools),
        segment,
        model: model.model ?? null,
        release: releaseOfCall(releases, model.traceId),
        before: state.last,
        input: model.inputTokens,
      });
    }
  }
  return units;
}

function growthUnits(timelines: readonly SessionTimeline[], releases: ReleaseOf) {
  return unitsOf(timelines)
    .filter((unit) => unit.models.length >= GROWTH_MIN_CALLS)
    .map(
      (unit): ContrastUnit => ({
        at: unit.models[0]!.at,
        hit: keepsGrowing(unit.models.map((model) => model.inputTokens)),
        calls: unit.calls.length,
        tools: count(unit.calls),
        segment: unit.calls.find((call) => call.segment)?.segment ?? null,
        model: unit.models[0]!.model ?? null,
        release: releaseOfCall(releases, unit.models[0]!.traceId),
      }),
    );
}

const KINDS: Readonly<Partial<Record<Problem["kind"], readonly CauseKind[]>>> = {
  error_group: ["calls", "segment", "release", "before", "input"],
  ended_on_failure: ["calls", "tool", "tool_count", "segment", "release"],
  answer_truncated: ["calls", "tool", "model", "segment", "release", "before", "input"],
  context_growth: ["calls", "tool", "tool_count", "model", "segment", "release"],
};

/** The search for one issue's cause; null on a kind none is searched for. */
export function searchCause(
  problem: Problem,
  timelines: readonly SessionTimeline[],
  releases: ReleaseOf = new Map(),
): ContrastResult | null {
  if (problem.kind === "change_point") return releaseTie(problem, timelines, releases);
  const kinds = KINDS[problem.kind];
  if (!kinds) return null;
  const units =
    problem.kind === "error_group"
      ? errorUnits(problem, timelines, releases)
      : problem.kind === "ended_on_failure"
        ? endedUnits(problem, timelines, releases)
        : problem.kind === "answer_truncated"
          ? truncationUnits(timelines, releases)
          : growthUnits(timelines, releases);
  return contrast(units, { kinds });
}

/** What the page reads of a search: the cause, and what was ruled out. */
export function causeReading(result: ContrastResult): IssueCauseReading {
  return { cause: result.cause, ruledOut: ruledOut(result) };
}

/**
 * The kinds whose cause and tier the stored row keeps, for the fix named from
 * the cause (`views/fixes/cause-fixes.ts`). Only kinds added with causes: an
 * existing kind's stored row reads as before, but for "Ended without an
 * answer" where time is the cause (`detect-run.ts`): its row then keeps that
 * cause, beside its driver.
 */
export const STORED_CAUSE_KINDS: ReadonlySet<Problem["kind"]> = new Set([
  "answer_truncated",
  "context_growth",
  "hidden_error",
  "fixed_call",
  "chained_calls",
  "costlier_model",
  "never_works",
  "time_limit_cut",
  "tool_pending",
  "empty_answer",
]);

/**
 * The cause and tier as stored metrics, beside the issue's own: names and
 * counts only. Empty for the other kinds and for a problem read without its
 * evidence (no tier).
 */
export function storedCause(
  problem: Pick<Problem, "kind" | "cause" | "tier"> & Partial<Pick<Problem, "metrics">>,
): Record<string, ProblemMetric> {
  // "Ended without an answer" is an existing kind: its row gains a cause only where time is the cause.
  const kept =
    STORED_CAUSE_KINDS.has(problem.kind) ||
    (problem.kind === "run_no_answer" && problem.cause?.cause?.kind === "tool_time") ||
    // Read with coverage: a call sent again after it returned keeps its tier, for its fix.
    (problem.kind === "repeated_call" && typeof problem.metrics?.sameArgsAfterAnswer === "number");
  // An error listed to look at keeps its tier, so no fix is named for it.
  if (problem.tier === "hypothesis" && problem.metrics?.lookAt === true)
    return { tier: problem.tier };
  if (!kept || !problem.tier) return {};
  const cause = problem.cause?.cause;
  return {
    ...(cause ? (problem.cause?.facts ?? {}) : {}),
    tier: problem.tier,
    ...(cause
      ? {
          causeKind: cause.kind,
          ...(cause.toolId === null ? {} : { causeTool: cause.toolId }),
          ...(cause.calls === null ? {} : { causeCalls: cause.calls }),
          ...(cause.value === null ? {} : { causeValue: cause.value }),
          causeHit: cause.with.hit,
          causeRuns: cause.with.runs,
          causeOtherHit: cause.without.hit,
          causeOtherRuns: cause.without.runs,
        }
      : {}),
  };
}
