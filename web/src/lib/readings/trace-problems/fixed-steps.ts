import { unitsOf } from "./detect-model";
import type { WindowFindings } from "./detect-window";
import { roundUsd } from "./timeline";
import type { ModelCall, ProblemInstance, ProblemMetric, SessionTimeline, ToolCall } from "./types";
import { delegatingTools } from "./waits";

/**
 * Model steps that decide nothing, read from the runs' structure. Two kinds:
 *
 * - `fixed_call`, a model used for one fixed call: runs that make exactly one
 *   tool call, always the same tool, with a model call before it and one after.
 *   Listed when there are enough of them (`FIXED_CALL_MIN_RUNS`, and a share of
 *   all runs), when nearly every one-call run calls this tool, and when most
 *   runs that call the tool are such runs. The model call before the call can
 *   still decide two things: which runs make the call, and what its arguments
 *   are. So the cause is said only where the traces rule out both
 *   (`fixedDecision`): nearly every run of the project, or of one agent, is such
 *   a run, and nearly every one sends the same arguments. Otherwise the issue is
 *   a hypothesis, with no fix.
 *
 * - `chained_calls`, two calls with a fixed step between: after tool A works,
 *   the next tool call is B, with exactly one model call between them and
 *   nothing else, in nearly every call of A, in both halves of the window. The
 *   model step between them decided nothing the traces can show: it is what a
 *   tool that runs A then B would save, and it is measured, not assumed.
 *
 * Only runs that carry their run id and send a model call per step are read:
 * with one model span a run, neither pattern can be seen, and nothing is said.
 * A tool that delegates or waits (`waits.ts`) is no fixed step: its time is a
 * sub-agent's or a person's. Pure.
 */

/** One-call runs of one tool, at least. */
export const FIXED_CALL_MIN_RUNS = 50;
/** ...and at least this share of the runs read. */
export const FIXED_CALL_MIN_RUN_SHARE = 0.1;
/** The tool's share of every one-call run: the model does not choose among tools. */
export const FIXED_CALL_ONE_CALL_SHARE = 0.9;
/** The share of the runs that call the tool that are one-call runs: not a general tool that is sometimes enough alone. */
export const FIXED_CALL_TOOL_SHARE = 0.5;
/** Runs that send an argument hash, at least, before the arguments say anything. */
export const SAME_ARGS_MIN_RUNS = 20;
/** The share of them that send the most common arguments: the model adds nothing to the call. */
export const SAME_ARGS_SHARE = 0.9;
/** The share of a scope's runs (the project, or one agent) that are such runs: the model does not choose which runs make the call. */
export const FIXED_SCOPE_SHARE = 0.9;
/** Calls of the first tool that worked, at least. */
export const CHAIN_MIN_CALLS = 20;
/** The share of them followed by the second tool through one model step: overall, and in each half of the window. */
export const CHAIN_MIN_SHARE = 0.95;
/** Calls of the first tool in each half of the window, at least. */
export const CHAIN_HALF_MIN_CALLS = 8;

const round = (value: number, places = 4): number =>
  Math.round(value * 10 ** places) / 10 ** places;
const endOf = (call: ToolCall): number => call.at + (call.tookMs ?? 0);
const medianOf = (values: readonly number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** What a set of model steps costs: tokens, money where priced, and time where carried. */
function stepFacts(steps: readonly ModelCall[]): Record<string, ProblemMetric> {
  const tokens = steps.map((step) => step.tokens);
  const priced = steps.flatMap((step) => (step.costUsd === null ? [] : [step.costUsd]));
  const timed = steps.flatMap((step) => (typeof step.tookMs === "number" ? [step.tookMs] : []));
  return {
    stepTokens: Math.round(medianOf(tokens) ?? 0),
    stepTokensTotal: tokens.reduce((total, n) => total + n, 0),
    ...(priced.length > 0
      ? { stepCostUsd: roundUsd(priced.reduce((total, usd) => total + usd, 0)) }
      : {}),
    ...(timed.length > 0
      ? {
          stepMs: Math.round(medianOf(timed)!),
          stepMsTotal: timed.reduce((total, ms) => total + ms, 0),
        }
      : {}),
  };
}

interface Run {
  sessionId: string;
  /** Where the run ran (harness or agent), as its tool calls say; null when none says. */
  segment: string | null;
  models: readonly ModelCall[];
  calls: readonly ToolCall[];
}

/** Every run that carries its run id, with where it ran: what a scope's share is counted over. */
function everyRun(timelines: readonly SessionTimeline[]): { segment: string | null }[] {
  return unitsOf(timelines).flatMap((unit) =>
    (unit.models[0]?.traceId ?? unit.calls[0]?.traceId)
      ? [{ segment: unit.calls.find((call) => call.segment)?.segment ?? null }]
      : [],
  );
}

/** The runs that can be read: they carry their run id and at least two model calls, one before the first tool call. */
function readableRuns(timelines: readonly SessionTimeline[]): Run[] {
  return unitsOf(timelines).flatMap((unit): Run[] => {
    const first = unit.models[0];
    if (!first?.traceId || unit.models.length < 2) return [];
    if (unit.calls.length > 0 && first.at > unit.calls[0]!.at) return [];
    return [
      {
        sessionId: unit.timeline.sessionId,
        segment: unit.calls.find((call) => call.segment)?.segment ?? null,
        models: unit.models,
        calls: unit.calls,
      },
    ];
  });
}

/** The run's one tool call that worked, with the model call before it; null when the run is not such a run. */
function soleCall(run: Run): { call: ToolCall; before: ModelCall } | null {
  if (run.calls.length !== 1) return null;
  const call = run.calls[0]!;
  if (call.outcome !== "ok") return null;
  const before = run.models.filter((model) => model.at <= call.at).at(-1);
  const after = run.models.some((model) => model.at > call.at && model.at >= endOf(call));
  return before && after ? { call, before } : null;
}

/** A call that worked, the call after it, and the model calls between them. */
interface After {
  run: Run;
  call: ToolCall;
  next: ToolCall | null;
  between: ModelCall[];
}

/** Each working call of a run with what follows it. Model calls are counted only when the next call starts after this one ended. */
function followersOf(run: Run): After[] {
  return run.calls.flatMap((call, index): After[] => {
    if (call.outcome !== "ok") return [];
    const next = run.calls[index + 1] ?? null;
    const between =
      next && next.at >= endOf(call)
        ? run.models.filter((model) => model.at >= endOf(call) && model.at <= next.at)
        : [];
    return [{ run, call, next, between }];
  });
}

/** Whether a call is followed by another tool through exactly one model call. */
const chainedTo = (one: After): string | null =>
  one.next && one.next.toolId !== one.call.toolId && one.between.length === 1
    ? one.next.toolId
    : null;

/** The share of runs that make one tool call, of this tool, with a model call before it and one after; null without a run to read. */
export function fixedCallShare(
  timelines: readonly SessionTimeline[],
  toolId: string,
): { value: number; base: number } | null {
  const runs = readableRuns(timelines);
  if (runs.length === 0) return null;
  const fixed = runs.filter((run) => soleCall(run)?.call.toolId === toolId).length;
  return { value: fixed / runs.length, base: runs.length };
}

/** The share of runs where `first` is followed by `next` through exactly one model call; null without a run to read. */
export function chainedShare(
  timelines: readonly SessionTimeline[],
  first: string,
  next: string,
): { value: number; base: number } | null {
  const runs = readableRuns(timelines);
  if (runs.length === 0) return null;
  const chained = runs.filter((run) =>
    followersOf(run).some((one) => one.call.toolId === first && chainedTo(one) === next),
  ).length;
  return { value: chained / runs.length, base: runs.length };
}

/** The fixed calls and the chained calls of the window, as occurrences, with each issue's facts. */
export function detectFixedSteps(
  timelines: readonly SessionTimeline[],
  /** Tools that wait (`waits.ts`), named by the caller; tools that delegate are read here. */
  untimed?: ReadonlySet<string>,
  /**
   * With coverage (`sessionIssueCoverage`), a tool whose one-call runs are a
   * tenth of the project's runs is read even where other tools also make
   * one-call runs: listed at the tier its arguments hold.
   */
  coverage = false,
): WindowFindings {
  const runs = readableRuns(timelines);
  const skip = new Set<string>([...delegatingTools(timelines), ...(untimed ?? [])]);
  const fixed = fixedCalls(runs, everyRun(timelines), skip, coverage);
  const chained = chainedCalls(runs, skip);
  return {
    instances: [...fixed.instances, ...chained.instances],
    facts: new Map([...fixed.facts, ...chained.facts]),
  };
}

/** The same arguments: among the calls that send a hash, how many send the most common one. */
function argsOf(calls: readonly ToolCall[]): { hashed: number; same: number; fixed: boolean } {
  const hashes = new Map<string, number>();
  for (const call of calls)
    if (call.argsExact && call.argsKey)
      hashes.set(call.argsKey, (hashes.get(call.argsKey) ?? 0) + 1);
  const hashed = [...hashes.values()].reduce((total, n) => total + n, 0);
  const same = Math.max(0, ...hashes.values());
  return { hashed, same, fixed: hashed >= SAME_ARGS_MIN_RUNS && same >= SAME_ARGS_SHARE * hashed };
}

function fixedCalls(
  runs: readonly Run[],
  every: readonly { segment: string | null }[],
  skip: ReadonlySet<string>,
  coverage = false,
): WindowFindings {
  const instances: ProblemInstance[] = [];
  const facts = new Map<string, Record<string, ProblemMetric>>();
  // Runs that call each tool, and the runs whose only call it is, with a model call before and one after.
  const toolRuns = new Map<string, number>();
  const oneCall = new Map<string, { run: Run; call: ToolCall; before: ModelCall }[]>();
  let oneCallRuns = 0;
  for (const run of runs) {
    for (const toolId of new Set(run.calls.map((call) => call.toolId)))
      toolRuns.set(toolId, (toolRuns.get(toolId) ?? 0) + 1);
    const sole = soleCall(run);
    if (!sole) continue;
    oneCallRuns += 1;
    const list = oneCall.get(sole.call.toolId) ?? [];
    oneCall.set(sole.call.toolId, list);
    list.push({ run, ...sole });
  }
  for (const [toolId, found] of oneCall) {
    if (skip.has(toolId)) continue;
    if (found.length < FIXED_CALL_MIN_RUNS) continue;
    if (found.length < FIXED_CALL_MIN_RUN_SHARE * runs.length) continue;
    if (!coverage && found.length < FIXED_CALL_ONE_CALL_SHARE * oneCallRuns) continue;
    if (found.length < FIXED_CALL_TOOL_SHARE * (toolRuns.get(toolId) ?? 0)) continue;
    // Which runs make the call: the model does not choose them where nearly every run of the project is such a
    // run, or nearly every run of one agent. A run with no tool call names no agent: it counts against each one.
    const bySegment = new Map<string, typeof found>();
    for (const one of found) {
      if (!one.run.segment) continue;
      const list = bySegment.get(one.run.segment) ?? [];
      bySegment.set(one.run.segment, list);
      list.push(one);
    }
    const [segment, inSegment] = [...bySegment].sort((a, b) => b[1].length - a[1].length)[0] ?? [];
    const segmentRuns = segment
      ? every.filter((run) => run.segment === segment || run.segment === null).length
      : 0;
    const scope =
      found.length >= FIXED_SCOPE_SHARE * every.length
        ? { segment: null, runs: every.length, fixed: found }
        : segment &&
            inSegment &&
            inSegment.length >= SAME_ARGS_MIN_RUNS &&
            inSegment.length >= FIXED_SCOPE_SHARE * segmentRuns
          ? { segment, runs: segmentRuns, fixed: inSegment }
          : null;
    // The arguments: where nearly every such run sends the same ones, the model adds nothing to the call.
    const args = argsOf((scope?.fixed ?? found).map(({ call }) => call));
    for (const { run, call, before } of found) {
      instances.push({
        kind: "fixed_call",
        subjectKey: toolId,
        toolIds: [toolId],
        sessionId: run.sessionId,
        startAt: run.models[0]!.at,
        endAt: Math.max(endOf(call), run.models.at(-1)!.at),
        calls: 1,
        toolMs: call.tookMs ?? 0,
        argsBytes: call.argsBytes ?? 0,
        eventId: call.eventId,
        eventIds: [call.eventId],
        // The step that decided the call: what a direct call would not pay.
        costUsd: before.costUsd,
        tokens: before.tokens,
        metrics: {},
      });
    }
    facts.set(`fixed_call:${toolId}`, {
      runs: runs.length,
      fixedRuns: found.length,
      fixedRunShare: round(found.length / runs.length),
      oneCallRuns,
      oneCallShare: round(found.length / oneCallRuns),
      toolRuns: toolRuns.get(toolId) ?? 0,
      hashedRuns: args.hashed,
      sameArgsRuns: args.same,
      sameArgs: args.fixed,
      // The scope the share is read in: one agent when it holds there, else the project.
      ...(scope?.segment ? { scopeSegment: scope.segment } : {}),
      scopeRuns: scope?.runs ?? every.length,
      scopeFixedRuns: scope?.fixed.length ?? found.length,
      // Neither which runs make the call nor its arguments are the model's to decide.
      fixedDecision: scope !== null && args.fixed,
      ...stepFacts(found.map(({ before }) => before)),
    });
  }
  return { instances, facts };
}

function chainedCalls(runs: readonly Run[], skip: ReadonlySet<string>): WindowFindings {
  const instances: ProblemInstance[] = [];
  const facts = new Map<string, Record<string, ProblemMetric>>();
  // Each call of a tool that worked, with the call after it and the model calls between them.
  const afterTool = new Map<string, After[]>();
  for (const run of runs) {
    for (const one of followersOf(run)) {
      const list = afterTool.get(one.call.toolId) ?? [];
      afterTool.set(one.call.toolId, list);
      list.push(one);
    }
  }
  for (const [first, calls] of afterTool) {
    if (skip.has(first) || calls.length < CHAIN_MIN_CALLS) continue;
    const followedBy = new Map<string, After[]>();
    for (const one of calls) {
      // Exactly one model call between them, and the second call starts after the first ended.
      const second = chainedTo(one);
      if (!second) continue;
      const list = followedBy.get(second) ?? [];
      followedBy.set(second, list);
      list.push(one);
    }
    for (const [second, chained] of followedBy) {
      if (skip.has(second) || chained.length < CHAIN_MIN_SHARE * calls.length) continue;
      // Both halves of the window say the same, so one busy day is not a habit.
      const ordered = [...calls].sort((a, b) => a.call.at - b.call.at);
      const middle = ordered[Math.floor(ordered.length / 2)]!.call.at;
      const halves = [
        ordered.filter((one) => one.call.at < middle),
        ordered.filter((one) => one.call.at >= middle),
      ];
      const inChain = new Set(chained);
      const shares = halves.map((half) =>
        half.length >= CHAIN_HALF_MIN_CALLS
          ? half.filter((one) => inChain.has(one)).length / half.length
          : 0,
      );
      if (shares.some((share) => share < CHAIN_MIN_SHARE)) continue;
      const subjectKey = `${first}>${second}`;
      for (const { run, call, next, between } of chained) {
        const step = between[0]!;
        instances.push({
          kind: "chained_calls",
          subjectKey,
          toolIds: [first, second],
          sessionId: run.sessionId,
          startAt: call.at,
          endAt: endOf(next!),
          calls: 2,
          toolMs: (call.tookMs ?? 0) + (next!.tookMs ?? 0),
          argsBytes: (call.argsBytes ?? 0) + (next!.argsBytes ?? 0),
          eventId: next!.eventId,
          eventIds: [call.eventId, next!.eventId],
          // The step between the two calls: what one tool that runs both would not pay.
          costUsd: step.costUsd,
          tokens: step.tokens,
          metrics: {},
        });
      }
      // The second call's arguments: the same every time, it needs nothing the model step would write.
      const secondArgs = argsOf(chained.map((one) => one.next!));
      facts.set(`chained_calls:${subjectKey}`, {
        firstCalls: calls.length,
        chainedCalls: chained.length,
        chainedShare: round(chained.length / calls.length),
        firstHalfShare: round(shares[0]!),
        secondHalfShare: round(shares[1]!),
        runs: runs.length,
        chainedRuns: new Set(chained.map((one) => one.run)).size,
        chainedRunShare: round(new Set(chained.map((one) => one.run)).size / runs.length),
        secondHashed: secondArgs.hashed,
        secondSameArgs: secondArgs.same,
        secondFixedArgs: secondArgs.fixed,
        ...stepFacts(chained.map((one) => one.between[0]!)),
      });
    }
  }
  return { instances, facts };
}
