import type { EvalJudgeEvidence } from "./eval-judge";

/**
 * What the judge of evals reads of one trial, as text, and what of it did not fit. A part that is
 * too long keeps its start and its end, and says how many characters are missing between them.
 */
export type JudgeReading = {
  text: string;
  /** One sentence for the person who reads the result. Absent when nothing was cut. */
  notSeen?: string;
};

type ToolCall = EvalJudgeEvidence["toolCalls"][number];

/** The input, the earlier turns, the expected output and the output are each cut to this. */
export const JUDGE_PART_CHARS = 8_000;
/** The space of the arguments and results of all tool calls. One result can be a page of data. */
export const JUDGE_TOOL_CALLS_CHARS = 100_000;
/** Of more calls, the judge sees the first half and the last half of this number. */
const MAX_TOOL_CALLS = 500;

export function judgeReading({
  input,
  earlierTurns,
  expectedOutput,
  output,
  toolCalls,
}: EvalJudgeEvidence): JudgeReading {
  const missing = new Missing();
  const part = (label: string, value: unknown, what: string) =>
    `${label}:\n${cutMiddle(textOf(value), JUDGE_PART_CHARS, (count) => missing.add(what, count))}`;
  const turns = earlierTurns.map(({ role, text }) => `${role}: ${text}`).join("\n");
  const text = [
    ...(earlierTurns.length > 0 ? [part("Earlier turns", turns, "earlier turns")] : []),
    part("Input of the run", input, "input"),
    ...(expectedOutput ? [part("Expected output", expectedOutput, "expected output")] : []),
    `Tool calls of the run:\n${toolCallsText(toolCalls, missing)}`,
    part("Output of the run", output, "output"),
  ].join("\n\n");
  const notSeen = missing.sentence();
  return notSeen ? { text, notSeen } : { text };
}

/** Each call with its share of the space, so a long result cannot hide another call. */
function toolCallsText(calls: readonly ToolCall[], missing: Missing): string {
  if (calls.length === 0) return "(none)";
  const over = Math.max(0, calls.length - MAX_TOOL_CALLS);
  const half = MAX_TOOL_CALLS / 2;
  const kept = over > 0 ? [...calls.slice(0, half), ...calls.slice(-half)] : calls;
  const parts = kept.map((call) => ({
    name: call.name,
    args: textOf(call.arguments),
    result: call.error ?? textOf(call.result),
  }));
  const shares = shareOut(
    parts.map(({ args, result }) => args.length + result.length),
    JUDGE_TOOL_CALLS_CHARS,
  );
  const lines = parts.map(({ name, args, result }, index) => {
    const [forArgs = 0, forResult = 0] = shareOut([args.length, result.length], shares[index] ?? 0);
    const shownArgs = cutMiddle(args, forArgs, (count) => missing.add("tool arguments", count));
    const shownResult = cutMiddle(result, forResult, (count) => missing.add("tool results", count));
    return `${name}(${shownArgs}) -> ${shownResult}`;
  });
  if (over > 0) {
    missing.calls = over;
    lines.splice(half, 0, `[${over} tool calls are missing here]`);
  }
  return lines.join("\n");
}

/** What was cut, added up for each part, in the order in which it was found. */
class Missing {
  calls = 0;
  private readonly characters = new Map<string, number>();

  add(what: string, count: number): void {
    this.characters.set(what, (this.characters.get(what) ?? 0) + count);
  }

  sentence(): string | undefined {
    const parts = [...this.characters].map(
      ([what, n]) => `${counted(n, "character")} of the ${what}`,
    );
    if (this.calls > 0) parts.unshift(counted(this.calls, "tool call"));
    const last = parts.pop();
    if (last === undefined) return undefined;
    const list = parts.length > 0 ? `${parts.join(", ")} and ${last}` : last;
    return `The judge did not see ${list}.`;
  }
}

/**
 * Divides the space: a text that is shorter than an equal share takes its length, and the longer
 * ones divide what it leaves.
 */
function shareOut(lengths: readonly number[], space: number): number[] {
  const shares = lengths.map(() => 0);
  const shortestFirst = lengths.map((_, index) => index);
  shortestFirst.sort((a, b) => (lengths[a] ?? 0) - (lengths[b] ?? 0));
  let left = space;
  for (const [done, index] of shortestFirst.entries()) {
    const equal = Math.floor(left / (lengths.length - done));
    const share = Math.min(lengths[index] ?? 0, equal);
    shares[index] = share;
    left -= share;
  }
  return shares;
}

/**
 * The start and the end of a text that is longer than `max`, with the count of what is missing. The
 * mark stays on the line: after a line break, the end of a result could look like another call.
 */
function cutMiddle(text: string, max: number, onCut: (count: number) => void): string {
  if (text.length <= max) return text;
  const mark = (count: number) => ` [${count} characters are missing here] `;
  const shown = Math.max(0, max - mark(text.length).length);
  const start = Math.ceil(shown / 2);
  const end = shown - start;
  const count = text.length - shown;
  onCut(count);
  return `${text.slice(0, start)}${mark(count)}${end > 0 ? text.slice(-end) : ""}`;
}

function counted(count: number, unit: string): string {
  return `${count.toLocaleString("en-US")} ${unit}${count === 1 ? "" : "s"}`;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value ?? null);
}
