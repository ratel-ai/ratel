/**
 * The streak rules: one tool called over and over (`repeated_call`), and two
 * or three tools run in the same order again and again (`call_circle`).
 * Agent health's session issues (`readings/trace-problems/detect-session.ts`)
 * find their occurrences with them, and task completion's `looped_out`
 * (`outcomes/endings/looped-out.ts`) reads a run that ended inside one with
 * {@link endedInLoop}, so both say the same of the same calls. Pure, with no
 * import, so the rules that run in the browser bundle can share it.
 */

/** One tool call, as much as the streak rules read. */
export interface LoopCall {
  toolId: string;
  /** Epoch ms the call started. */
  at: number;
  /** `error` for a failed call; anything else did not fail. */
  outcome: string | null;
  tookMs: number | null;
}

/** The thresholds the streak rules read (`ProblemThresholds` holds them). */
export interface LoopRules {
  /** One tool called this many times in a row is a repeated call. */
  repeatMinCalls: number;
  /** Calls of one repeated run are at most this far apart. */
  repeatGapMs: number;
  /** Going in circles is two or three tools run in the same order this many times in a row. */
  cycleMinRepeats: number;
}

/** A repeated call: indexes into the calls. */
export interface RepeatStreak {
  /** Every call of the streak, from the first to the last, parallel ones included. */
  start: number;
  end: number;
  /** The calls made one after another: the ones that count. */
  members: number[];
}

/** A circle: `calls[start..end]` is `pattern` run `repeats` times. */
export interface CircleStreak {
  start: number;
  end: number;
  /** The tools in the order the streak first ran them. */
  pattern: string[];
  repeats: number;
}

/**
 * Repeated calls: one tool many times in a row, none of them failing, each soon
 * after the last. A call that starts before an earlier one has finished runs
 * beside it: fanning out in parallel is one step of the agent's, not a repeat,
 * so only calls made one after another count.
 */
export function repeatedCallStreaks(calls: readonly LoopCall[], rules: LoopRules): RepeatStreak[] {
  const out: RepeatStreak[] = [];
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
      calls[j + 1]!.at - calls[j]!.at <= rules.repeatGapMs
    )
      j += 1;
    // The latest end so far is the bound: a short call can end inside a long one.
    let latestEnd = Number.NEGATIVE_INFINITY;
    const members: number[] = [];
    for (let k = i; k <= j; k += 1) {
      const call = calls[k]!;
      if (call.at >= latestEnd) members.push(k);
      latestEnd = Math.max(latestEnd, call.at + (call.tookMs ?? 0));
    }
    if (members.length >= rules.repeatMinCalls) out.push({ start: i, end: j, members });
    i = j + 1;
  }
  return out;
}

/** Going in circles: the same two or three different tools run in the same order again and again. */
export function callCircleStreaks(calls: readonly LoopCall[], rules: LoopRules): CircleStreak[] {
  const out: CircleStreak[] = [];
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
      if (repeats < rules.cycleMinRepeats) continue;
      out.push({ start: i, end: i + repeats * period - 1, pattern, repeats });
      matched = repeats * period;
      break;
    }
    i += matched > 0 ? matched : 1;
  }
  return out;
}

/** The streak a run ended inside, and the last of its calls. */
export interface LoopEnd {
  kind: "repeated_call" | "call_circle";
  /** The streak's tools. */
  toolIds: string[];
  /** Index of the streak's first call: the loop is the calls from here to the end. */
  start: number;
  /** Epoch ms of the run's last tool call. */
  lastAt: number;
}

/**
 * Whether the calls end inside a streak: after the streak began, no call of a
 * tool outside it worked. A step cap ends such a run: the agent was still going
 * round when it was stopped. A loop the agent left for a tool that worked is
 * not read: it got out and went on with the work. The latest streak that holds
 * is the one named. Null when none does.
 */
export function endedInLoop(calls: readonly LoopCall[], rules: LoopRules): LoopEnd | null {
  const last = calls.at(-1);
  if (last === undefined) return null;
  const streaks: Array<{ start: number; kind: LoopEnd["kind"]; toolIds: string[] }> = [
    ...repeatedCallStreaks(calls, rules).map((streak) => ({
      start: streak.start,
      kind: "repeated_call" as const,
      toolIds: [calls[streak.start]!.toolId],
    })),
    ...callCircleStreaks(calls, rules).map((streak) => ({
      start: streak.start,
      kind: "call_circle" as const,
      toolIds: streak.pattern,
    })),
  ].sort((a, b) => b.start - a.start);
  for (const streak of streaks) {
    const inside = new Set(streak.toolIds);
    const leftIt = calls
      .slice(streak.start)
      .some((call) => !inside.has(call.toolId) && call.outcome !== "error");
    if (!leftIt)
      return { kind: streak.kind, toolIds: streak.toolIds, start: streak.start, lastAt: last.at };
  }
  return null;
}
