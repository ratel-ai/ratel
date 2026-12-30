import { errorGroupId } from "./errors";
import { fingerprintError } from "./fingerprint";
import { type ProblemGroup, problemGroup } from "./groups";
import { BYTES_PER_TOKEN, roundUsd } from "./timeline";
import type {
  ErrorFingerprint,
  ModelCall,
  ProblemInstance,
  ProblemKind,
  SessionTimeline,
  ToolCall,
} from "./types";

/**
 * What each cause wastes, so the few causes behind most of the waste can be
 * named (a Pareto). Every call is counted once, under the first cause that
 * claims it:
 *
 * - a failed call: one wasted call and its time, under its error (tool and message);
 * - a repeated run: every call after the first, and their time;
 * - a circle: every call after the first round, and their time;
 * - a run of searches: every search after the first;
 * - a slow call: only the time over its tool's usual (median) time;
 * - large arguments: the bytes of every call after the first that sends them again;
 * - a recovery path: the calls of the detour between the failure and the call that worked;
 * - a change point in waiting: the time over the tool's level before the change.
 *
 * Time is the time the session waited (`ToolCall.waitedMs`): calls running
 * side by side share it, so a long call beside another is not counted twice.
 *
 * Tokens and model spend follow the same calls. Where the sessions sent
 * their model calls, they are measured: a wasted call or search costs the
 * model round trip that read its result (the model calls after it, up to the
 * next step), and a re-send of large arguments costs the round trip that
 * wrote them (the model calls before it, back to the step before). Where they
 * did not, tokens are estimated from what the traces do hold: the arguments
 * the wasted calls carried, {@link BYTES_PER_TOKEN} bytes a token, as tokens
 * the model wrote. That is a floor: the context each round trip reads again
 * is not in such traces. Waiting costs no tokens. Spend is only ever
 * measured; an estimate is priced on the page, at prices the reader picks.
 *
 * A cause's share is its part of the wasted calls, time, bytes and (measured)
 * tokens, averaged over the ones the window has any of, so a cause that
 * wastes only bytes and one that wastes only time are ranked on the same
 * scale. With the evidence check the share is on one unit instead, the calls
 * affected ({@link WasteOptions.unit}). Pure.
 */

export { BYTES_PER_TOKEN };

/** Tokens a cause wastes: measured from model calls, or estimated from arguments (then input is 0). */
export interface WasteTokens {
  input: number;
  output: number;
  /** Of the input, tokens read from the provider's cache, billed at a fraction of fresh input. Absent on readings made before it was read. */
  cached?: number;
}

export interface CauseWaste {
  /** The issue this cause is (`<kind>:<subject>`), so it opens where it is listed. */
  problemId: string;
  kind: ProblemKind;
  group: ProblemGroup;
  toolIds: readonly string[];
  /** Set on errors. */
  error?: ErrorFingerprint;
  wastedCalls: number;
  wastedMs: number;
  wastedBytes: number;
  failedCalls: number;
  /** Model spend on the wasted calls; null when the window sent no priced model call. */
  costUsd: number | null;
  /** Tokens of the wasted calls: measured when the window sent model calls, else estimated (see {@link WasteReading.tokensMeasured}). */
  tokens: WasteTokens;
  sessions: number;
  /** Its part of all waste, in [0, 1]. */
  share: number;
}

export interface WasteReading {
  /** Whether tokens come from the window's model calls, or are estimated from arguments. */
  tokensMeasured: boolean;
  /** Everything the window holds, for "of all calls"; `toolMs` is the time sessions waited on tools; `costUsd` is null without priced model calls. */
  totals: {
    calls: number;
    toolMs: number;
    argsBytes: number;
    failedCalls: number;
    costUsd: number | null;
    tokens: WasteTokens;
  };
  /** Everything wasted, every call counted once. */
  wasted: {
    calls: number;
    ms: number;
    bytes: number;
    failedCalls: number;
    costUsd: number | null;
    tokens: WasteTokens;
  };
  /** Largest share first. */
  causes: readonly CauseWaste[];
}

interface Draft extends Omit<CauseWaste, "sessions" | "share" | "costUsd" | "tokens"> {
  costUsd: number;
  input: number;
  output: number;
  cached: number;
  sessionIds: Set<string>;
}

interface Trip {
  costUsd: number;
  input: number;
  output: number;
  cached: number;
}

/** The time the session waited on a call, else its whole duration. */
/** Runs that gave the person nothing: every call they made is wasted. */
const NO_ANSWER_KINDS: ReadonlySet<ProblemKind> = new Set([
  "run_no_answer",
  "tool_pending",
  "empty_answer",
]);

const waitedOf = (call: ToolCall): number => call.waitedMs ?? call.tookMs ?? 0;

interface Located {
  sessionId: string;
  at: number;
  /** When the step before it started, or -Infinity. */
  previousAt: number;
  /** When the step after it started, or Infinity. */
  nextAt: number;
}

/** Each step's place in its session, by event id, and each session's model calls. */
function locate(timelines: readonly SessionTimeline[]) {
  const steps = new Map<string, Located>();
  const models = new Map<string, readonly ModelCall[]>();
  for (const timeline of timelines) {
    const list = timeline.steps.map((step) =>
      step.kind === "call"
        ? { id: step.call.eventId, at: step.call.at }
        : { id: step.search.eventId, at: step.search.at },
    );
    list.forEach((step, index) => {
      steps.set(step.id, {
        sessionId: timeline.sessionId,
        at: step.at,
        previousAt: list[index - 1]?.at ?? -Infinity,
        nextAt: list[index + 1]?.at ?? Infinity,
      });
    });
    models.set(timeline.sessionId, timeline.modelCalls);
  }
  const trip = (calls: readonly ModelCall[] | undefined, after: number, until: number): Trip => {
    const out: Trip = { costUsd: 0, input: 0, output: 0, cached: 0 };
    for (const call of calls ?? []) {
      if (call.at <= after || call.at > until) continue;
      out.costUsd += call.costUsd ?? 0;
      out.input += call.inputTokens;
      out.output += call.outputTokens;
      out.cached += call.cachedTokens ?? 0;
    }
    return out;
  };
  const all = [...models.values()].flat();
  return {
    /** The round trip that read this step's result. */
    after(id: string): Trip {
      const step = steps.get(id);
      return step
        ? trip(models.get(step.sessionId), step.at, step.nextAt)
        : { costUsd: 0, input: 0, output: 0, cached: 0 };
    },
    /** The round trip that wrote this step's arguments. */
    before(id: string): Trip {
      const step = steps.get(id);
      return step
        ? trip(models.get(step.sessionId), step.previousAt, step.at)
        : { costUsd: 0, input: 0, output: 0, cached: 0 };
    },
    priced: all.some((call) => call.costUsd !== null),
    /** Model calls with token counts were sent: tokens are measured, not estimated. */
    counted: all.some((call) => call.tokens > 0),
    all,
  };
}

export interface WasteOptions {
  /**
   * What a cause's share is a part of. `mixed` (as before): the average of its
   * parts of the wasted calls, time, bytes and measured tokens. `calls`: its
   * part of the calls affected alone (failed, extra, repeated, sent again, or
   * slower since a change), so every cause is ranked on one unit and one that
   * wastes only bytes cannot lead; time waited breaks a tie.
   */
  unit?: "calls" | "mixed";
  /**
   * Failed calls a window issue claims from its tool's errors, by issue id: the
   * failures over its control's rate (a harness against the others, a tool
   * against the days before). They are counted under it and not under the error.
   */
  excess?: ReadonlyMap<string, number>;
}

export function wasteOf(
  timelines: readonly SessionTimeline[],
  instances: readonly ProblemInstance[],
  medians: ReadonlyMap<string, number>,
  options: WasteOptions = {},
): WasteReading {
  const byCalls = options.unit === "calls";
  const calls = new Map<string, ToolCall>();
  for (const timeline of timelines)
    for (const call of timeline.calls) calls.set(call.eventId, call);
  const spend = locate(timelines);
  const drafts = new Map<string, Draft>();
  const draft = (
    problemId: string,
    base: Pick<CauseWaste, "kind" | "toolIds" | "error">,
  ): Draft => {
    let found = drafts.get(problemId);
    if (!found) {
      found = {
        problemId,
        group: problemGroup({ ...base, subjectKey: problemId.slice(problemId.indexOf(":") + 1) }),
        wastedCalls: 0,
        wastedMs: 0,
        wastedBytes: 0,
        failedCalls: 0,
        costUsd: 0,
        input: 0,
        output: 0,
        cached: 0,
        sessionIds: new Set(),
        ...base,
      };
      drafts.set(problemId, found);
    }
    return found;
  };
  /** Add a round trip's spend and tokens, or, without model calls, the estimate from the call's arguments. */
  const charge = (cause: Draft, trip: Trip, argsBytes: number | null | undefined) => {
    cause.costUsd += trip.costUsd;
    if (spend.counted) {
      cause.input += trip.input;
      cause.output += trip.output;
      cause.cached += trip.cached;
    } else {
      cause.output += Math.round((argsBytes ?? 0) / BYTES_PER_TOKEN);
    }
  };
  const callCounted = new Set<string>();
  const timeCounted = new Set<string>();

  // Failed calls a harness or a change from one day on claims: up to its excess, the first ones first.
  const claimed = new Map<string, Pick<CauseWaste, "problemId" | "kind" | "toolIds">>();
  const claimedOf = new Map<string, number>();
  for (const instance of instances) {
    if (
      instance.kind !== "segment_outlier" &&
      instance.kind !== "change_point" &&
      instance.kind !== "never_works"
    )
      continue;
    const problemId = `${instance.kind}:${instance.subjectKey}`;
    const excess = options.excess?.get(problemId) ?? 0;
    for (const eventId of instance.eventIds ?? [instance.eventId]) {
      const taken = claimedOf.get(problemId) ?? 0;
      if (taken >= excess) break;
      if (claimed.has(eventId) || calls.get(eventId)?.outcome !== "error") continue;
      claimed.set(eventId, { problemId, kind: instance.kind, toolIds: instance.toolIds });
      claimedOf.set(problemId, taken + 1);
    }
  }

  for (const timeline of timelines) {
    for (const call of timeline.calls) {
      if (call.outcome !== "error") continue;
      const error = fingerprintError(call.error);
      const claim = claimed.get(call.eventId);
      const cause = claim
        ? draft(claim.problemId, { kind: claim.kind, toolIds: claim.toolIds })
        : draft(`error_group:${errorGroupId(call.toolId, error)}`, {
            kind: "error_group",
            toolIds: [call.toolId],
            error,
          });
      cause.failedCalls += 1;
      cause.wastedCalls += 1;
      cause.wastedMs += waitedOf(call);
      charge(cause, spend.after(call.eventId), call.argsBytes);
      cause.sessionIds.add(timeline.sessionId);
      callCounted.add(call.eventId);
      timeCounted.add(call.eventId);
    }
  }

  for (const instance of instances) {
    const ids = instance.eventIds ?? [instance.eventId];
    const id = `${instance.kind}:${instance.subjectKey}`;
    if (
      instance.kind === "repeated_call" ||
      instance.kind === "call_circle" ||
      instance.kind === "recovery_path"
    ) {
      const cause = draft(id, { kind: instance.kind, toolIds: instance.toolIds });
      // A detour is the calls between the failure and the call that worked; a run, every call after the first; a circle, every round after the first.
      const wasted =
        instance.kind === "recovery_path"
          ? ids.slice(1, -1)
          : ids.slice(instance.kind === "repeated_call" ? 1 : instance.toolIds.length);
      for (const eventId of wasted) {
        const call = calls.get(eventId);
        if (!call || callCounted.has(eventId)) continue;
        callCounted.add(eventId);
        timeCounted.add(eventId);
        cause.wastedCalls += 1;
        cause.wastedMs += waitedOf(call);
        charge(cause, spend.after(eventId), call.argsBytes);
        cause.sessionIds.add(instance.sessionId);
      }
    } else if (NO_ANSWER_KINDS.has(instance.kind)) {
      // A run that ended without an answer, its task not completed, gave the user nothing: each call it
      // made, not yet counted, is wasted. No tokens are charged: the model calls after a call belong to
      // the session's next run.
      const cause = draft(id, { kind: instance.kind, toolIds: instance.toolIds });
      for (const eventId of ids) {
        const call = calls.get(eventId);
        if (!call || callCounted.has(eventId)) continue;
        callCounted.add(eventId);
        timeCounted.add(eventId);
        cause.wastedCalls += 1;
        cause.wastedMs += waitedOf(call);
      }
      cause.sessionIds.add(instance.sessionId);
    } else if (instance.kind === "search_run") {
      const cause = draft(id, { kind: instance.kind, toolIds: instance.toolIds });
      for (const eventId of ids.slice(1)) {
        cause.wastedCalls += 1;
        charge(cause, spend.after(eventId), 0);
      }
      cause.sessionIds.add(instance.sessionId);
    }
  }
  for (const instance of instances) {
    const ids = instance.eventIds ?? [instance.eventId];
    const id = `${instance.kind}:${instance.subjectKey}`;
    if (instance.kind === "slow_call") {
      const cause = draft(id, { kind: instance.kind, toolIds: instance.toolIds });
      for (const eventId of ids) {
        const call = calls.get(eventId);
        if (!call || call.tookMs === null || timeCounted.has(eventId)) continue;
        timeCounted.add(eventId);
        cause.wastedMs += Math.max(0, waitedOf(call) - (medians.get(call.toolId) ?? 0));
        cause.sessionIds.add(instance.sessionId);
      }
    } else if (
      instance.kind === "change_point" &&
      typeof instance.metrics.sessionExcessMs === "number" &&
      instance.metrics.sessionExcessMs > 0
    ) {
      // Only the time over the tool's level before the change, and only for calls no other cause has timed.
      if (ids.some((eventId) => timeCounted.has(eventId))) continue;
      const cause = draft(id, { kind: instance.kind, toolIds: instance.toolIds });
      for (const eventId of ids) timeCounted.add(eventId);
      cause.wastedMs += instance.metrics.sessionExcessMs;
      cause.sessionIds.add(instance.sessionId);
      // On one unit, a slowdown counts the calls that ran slower since it.
      if (byCalls) {
        for (const eventId of ids) {
          if (callCounted.has(eventId)) continue;
          callCounted.add(eventId);
          cause.wastedCalls += 1;
        }
      }
    } else if (instance.kind === "large_arguments") {
      const cause = draft(id, { kind: instance.kind, toolIds: instance.toolIds });
      for (const eventId of ids.slice(1)) {
        const bytes = calls.get(eventId)?.argsBytes ?? 0;
        cause.wastedBytes += bytes;
        charge(cause, spend.before(eventId), bytes);
        // On one unit, each call that sends the content again counts.
        if (byCalls && !callCounted.has(eventId)) {
          callCounted.add(eventId);
          cause.wastedCalls += 1;
        }
      }
      cause.sessionIds.add(instance.sessionId);
    }
  }

  const all = [...calls.values()];
  const list = [...drafts.values()];
  const wastedCost = list.reduce((total, cause) => total + cause.costUsd, 0);
  const wasted = {
    calls: list.reduce((total, cause) => total + cause.wastedCalls, 0),
    ms: list.reduce((total, cause) => total + cause.wastedMs, 0),
    bytes: list.reduce((total, cause) => total + cause.wastedBytes, 0),
    failedCalls: list.reduce((total, cause) => total + cause.failedCalls, 0),
    costUsd: spend.priced ? roundUsd(wastedCost) : null,
    tokens: {
      input: list.reduce((total, cause) => total + cause.input, 0),
      output: list.reduce((total, cause) => total + cause.output, 0),
      cached: list.reduce((total, cause) => total + cause.cached, 0),
    },
  };
  const wastedTokens = wasted.tokens.input + wasted.tokens.output;
  const parts = [
    { total: wasted.calls, of: (cause: Draft) => cause.wastedCalls },
    { total: wasted.ms, of: (cause: Draft) => cause.wastedMs },
    { total: wasted.bytes, of: (cause: Draft) => cause.wastedBytes },
    // Measured tokens rank the model's work; estimated ones are the bytes again, so they do not count twice.
    { total: spend.counted ? wastedTokens : 0, of: (cause: Draft) => cause.input + cause.output },
  ].filter((part) => part.total > 0);
  const causes = list
    .map(
      ({ sessionIds, input, output, cached, ...cause }): CauseWaste => ({
        ...cause,
        costUsd: spend.priced ? roundUsd(cause.costUsd) : null,
        tokens: { input, output, cached },
        sessions: sessionIds.size,
        share: byCalls
          ? wasted.calls > 0
            ? cause.wastedCalls / wasted.calls
            : 0
          : parts.length === 0
            ? 0
            : parts.reduce(
                (total, part) =>
                  total + part.of({ sessionIds, input, output, cached, ...cause }) / part.total,
                0,
              ) / parts.length,
      }),
    )
    .filter((cause) => cause.share > 0)
    .sort(
      (a, b) =>
        b.share - a.share ||
        (byCalls ? b.wastedMs - a.wastedMs : 0) ||
        b.sessions - a.sessions ||
        (a.problemId < b.problemId ? -1 : 1),
    );
  const allCost = spend.all.reduce((total, call) => total + (call.costUsd ?? 0), 0);
  const allArgsBytes = all.reduce((total, call) => total + (call.argsBytes ?? 0), 0);
  return {
    tokensMeasured: spend.counted,
    totals: {
      calls: all.length,
      toolMs: all.reduce((total, call) => total + waitedOf(call), 0),
      argsBytes: all.reduce((total, call) => total + (call.argsBytes ?? 0), 0),
      failedCalls: all.filter((call) => call.outcome === "error").length,
      costUsd: spend.priced ? roundUsd(allCost) : null,
      tokens: spend.counted
        ? {
            input: spend.all.reduce((total, call) => total + call.inputTokens, 0),
            output: spend.all.reduce((total, call) => total + call.outputTokens, 0),
            cached: spend.all.reduce((total, call) => total + (call.cachedTokens ?? 0), 0),
          }
        : { input: 0, output: Math.round(allArgsBytes / BYTES_PER_TOKEN) },
    },
    wasted,
    causes,
  };
}

/** The Pareto: the fewest causes, largest first, that make up `target` of all waste (at least one; `max` caps them only when given). */
export function vitalFew(
  reading: WasteReading,
  target = 0.8,
  max = Number.POSITIVE_INFINITY,
): { causes: readonly CauseWaste[]; share: number } {
  const causes: CauseWaste[] = [];
  let share = 0;
  for (const cause of reading.causes) {
    if (causes.length >= max || (causes.length > 0 && share >= target)) break;
    causes.push(cause);
    share += cause.share;
  }
  return { causes, share: Math.min(1, share) };
}

export const EMPTY_WASTE: WasteReading = {
  tokensMeasured: false,
  totals: {
    calls: 0,
    toolMs: 0,
    argsBytes: 0,
    failedCalls: 0,
    costUsd: null,
    tokens: { input: 0, output: 0 },
  },
  wasted: {
    calls: 0,
    ms: 0,
    bytes: 0,
    failedCalls: 0,
    costUsd: null,
    tokens: { input: 0, output: 0 },
  },
  causes: [],
};
