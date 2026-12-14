import type { SessionTimeline, ToolCall } from "./types";

/**
 * Tools whose time is not the tool being slow.
 *
 * A tool that **delegates** hands the work to a sub-agent: its time is the
 * sub-agent's model calls and tool calls. It is read from the run's structure,
 * never from a name: a model call of the same run starts while the call is
 * running and ends before the call does, in half or more of the tool's timed
 * calls. A model call that outlasts the tool call is another branch of the run
 * at work beside it, not the tool's own sub-agent. Only calls that carry their
 * run (the OTel lane, whose time is the span's start) are read, so a row
 * stamped at the end of a call is never taken for one.
 *
 * A tool that **waits** (for a person, an approval, a timer) is named by the
 * caller, which has the rule for it; this module holds none, and stays pure.
 *
 * The rules that judge a tool's speed leave both out.
 */

/** Timed calls a tool needs, in runs that sent model calls, before it is read at all. */
export const DELEGATE_MIN_CALLS = 5;
/** The share of them with a model call starting inside that marks a tool as delegating. */
export const DELEGATE_MIN_SHARE = 0.5;

export const WAIT_REASONS = ["delegates", "waits"] as const;
export type WaitReason = (typeof WAIT_REASONS)[number];

/** The caller's rule for a tool that waits: its id and how long its finished calls took. */
export type WaitCheck = (toolId: string, durationsMs: readonly number[]) => boolean;

const endOf = (call: ToolCall): number => call.at + (call.tookMs ?? 0);

/** Each tool's timed calls in runs that sent model calls, and how many had a model call start and end inside. */
export function delegationCounts(
  timelines: readonly SessionTimeline[],
): Map<string, { timed: number; delegated: number }> {
  const counts = new Map<string, { timed: number; delegated: number }>();
  for (const timeline of timelines) {
    const modelStarts = new Map<string, { at: number; end: number }[]>();
    for (const model of timeline.modelCalls) {
      if (!model.traceId) continue;
      // Where the model call carries no time, only its start is read, as before.
      const span = { at: model.at, end: model.at + (model.tookMs ?? 0) };
      const list = modelStarts.get(model.traceId);
      if (list) list.push(span);
      else modelStarts.set(model.traceId, [span]);
    }
    if (modelStarts.size === 0) continue;
    const timedByRun = new Map<string, ToolCall[]>();
    for (const call of timeline.calls) {
      if (!call.traceId || call.tookMs === null || call.tookMs <= 0) continue;
      if (!modelStarts.has(call.traceId)) continue;
      const list = timedByRun.get(call.traceId);
      if (list) list.push(call);
      else timedByRun.set(call.traceId, [call]);
    }
    for (const [traceId, calls] of timedByRun) {
      // A model call that starts while several calls run belongs to the one that ends last: the
      // call around the others. A tool a sub-agent uses is then not read as delegating itself.
      const delegated = new Set<ToolCall>();
      for (const { at, end } of modelStarts.get(traceId)!) {
        let outer: ToolCall | null = null;
        for (const call of calls) {
          if (at <= call.at || at >= endOf(call) || end > endOf(call)) continue;
          if (!outer || endOf(call) > endOf(outer)) outer = call;
        }
        if (outer) delegated.add(outer);
      }
      for (const call of calls) {
        const entry = counts.get(call.toolId) ?? { timed: 0, delegated: 0 };
        counts.set(call.toolId, entry);
        entry.timed += 1;
        if (delegated.has(call)) entry.delegated += 1;
      }
    }
  }
  return counts;
}

/** The tools that hand their work to a sub-agent, read from the runs' structure. */
export function delegatingTools(timelines: readonly SessionTimeline[]): Set<string> {
  const out = new Set<string>();
  for (const [toolId, { timed, delegated }] of delegationCounts(timelines)) {
    if (timed >= DELEGATE_MIN_CALLS && delegated / timed >= DELEGATE_MIN_SHARE) out.add(toolId);
  }
  return out;
}

/**
 * Every tool whose time is a wait or a sub-agent's work, with why. A tool that
 * delegates is said to delegate, whatever its name says.
 */
export function waitingTools(
  timelines: readonly SessionTimeline[],
  waits?: WaitCheck,
): Map<string, WaitReason> {
  const out = new Map<string, WaitReason>();
  for (const toolId of delegatingTools(timelines)) out.set(toolId, "delegates");
  if (!waits) return out;
  const durations = new Map<string, number[]>();
  for (const timeline of timelines) {
    for (const call of timeline.calls) {
      const list = durations.get(call.toolId) ?? [];
      durations.set(call.toolId, list);
      if (call.outcome !== "unfinished" && call.tookMs !== null) list.push(call.tookMs);
    }
  }
  for (const [toolId, took] of durations) {
    if (!out.has(toolId) && waits(toolId, took)) out.set(toolId, "waits");
  }
  return out;
}
