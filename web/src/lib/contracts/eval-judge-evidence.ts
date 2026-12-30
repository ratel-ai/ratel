import type { EvalJudgeEvidence } from "./eval-judge";

/**
 * What a judge reads of one run, as text, and what of it did not fit: the judge of evals and the
 * judge of live scorers, so a rule about an action means the same in both. A part that is too long
 * keeps its start and its end, and says how many characters are missing between them.
 */
export type JudgeReading = {
  text: string;
  /** One sentence for the person who reads the result. Absent when nothing was cut. */
  notSeen?: string;
};

type ToolCall = EvalJudgeEvidence["toolCalls"][number];

/** The input, the earlier turns, the expected output and the output are each cut to this. */
export const JUDGE_PART_CHARS = 8_000;
/** The space of all tool calls together. */
export type ToolCallSpace = {
  chars: number;
  /** Whether the names are in `chars` too, so the whole part has a fixed size. */
  countsNames: boolean;
};
/** An eval has few trials, and one result can be a page of data. */
const EVAL_TOOL_CALLS: ToolCallSpace = { chars: 100_000, countsNames: false };
/** Live scoring reads many runs. The name of a call and whether it failed matter most there. */
export const LIVE_TOOL_CALLS: ToolCallSpace = { chars: 8_000, countsNames: true };
/** Of more calls, the judge sees the first half and the last half of this number. */
const MAX_TOOL_CALLS = 500;
/** A name is cut to this where the names count. */
const NAME_CHARS = 100;
const FAILED = "[failed] ";

export function judgeReading(
  { input, earlierTurns, expectedOutput, output, toolCalls }: Omit<EvalJudgeEvidence, "question">,
  space: ToolCallSpace = EVAL_TOOL_CALLS,
): JudgeReading {
  const missing = new Missing();
  const part = (label: string, value: unknown, what: string) =>
    `${label}:\n${cutMiddle(textOf(value), JUDGE_PART_CHARS, (count) => missing.add(what, count))}`;
  const turns = earlierTurns.map(({ role, text }) => `${role}: ${text}`).join("\n");
  const text = [
    ...(earlierTurns.length > 0 ? [part("Earlier turns", turns, "earlier turns")] : []),
    part("Input of the run", input, "input"),
    ...(expectedOutput ? [part("Expected output", expectedOutput, "expected output")] : []),
    `Tool calls of the run:\n${toolCallsText(toolCalls, space, missing)}`,
    part("Output of the run", output, "output"),
  ].join("\n\n");
  const notSeen = missing.sentence();
  return notSeen ? { text, notSeen } : { text };
}

/** Each call with its share of the space, so a long result cannot hide another call. */
function toolCallsText(
  calls: readonly ToolCall[],
  { chars, countsNames }: ToolCallSpace,
  missing: Missing,
): string {
  if (calls.length === 0) return "(none)";
  const parts = calls.map(({ name, arguments: args, result, error }) => ({
    name: countsNames ? name.slice(0, NAME_CHARS) : name,
    args: textOf(args),
    mark: error === undefined ? "" : FAILED,
    result: error ?? textOf(result),
  }));
  /** What a call takes before its first shown character. */
  const frames = parts.map(({ name, mark }) =>
    countsNames ? `${name}() -> ${mark}\n`.length + 2 * NO_ROOM.length : 0,
  );
  // The calls in the middle are left out until the names of the others fit.
  let most = Math.min(calls.length, MAX_TOOL_CALLS);
  const ends = <Item>(items: readonly Item[]) =>
    items.length > most
      ? [...items.slice(0, Math.ceil(most / 2)), ...items.slice(items.length - (most >> 1))]
      : items;
  const framed = () => ends(frames).reduce((sum, length) => sum + length, 0);
  while (most > 1 && framed() > chars) most -= 1;
  const kept = ends(parts);
  const shares = shareOut(
    kept.map(({ args, result }) => args.length + result.length),
    Math.max(0, chars - framed()),
  );
  const lines = kept.map(({ name, args, mark, result }, index) => {
    const [forArgs = 0, forResult = 0] = shareOut([args.length, result.length], shares[index] ?? 0);
    const shownArgs = cutMiddle(args, forArgs, (count) => missing.add("tool arguments", count));
    const shownResult = cutMiddle(result, forResult, (count) => missing.add("tool results", count));
    return `${name}(${shownArgs}) -> ${mark}${shownResult}`;
  });
  const over = calls.length - kept.length;
  if (over > 0) {
    missing.calls = over;
    lines.splice(Math.ceil(most / 2), 0, `[${over} tool calls are missing here]`);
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

/** Stands for a text that has no room even for the count of what is missing. */
const NO_ROOM = "[…]";

/**
 * The start and the end of a text that is longer than `max`, with the count of what is missing. The
 * mark stays on the line: after a line break, the end of a result could look like another call.
 */
function cutMiddle(text: string, max: number, onCut: (count: number) => void): string {
  if (text.length <= max) return text;
  const mark = (count: number) => ` [${count} characters are missing here] `;
  if (max < mark(text.length).length) {
    onCut(text.length);
    return NO_ROOM;
  }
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
