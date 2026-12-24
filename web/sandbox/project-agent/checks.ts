import type { Write, WriteTool } from "./writes";

/**
 * The deterministic checks of a run. They decide only what a program can decide: the text holds each
 * expected fact, and the agent wrote what the case asks for and nothing else.
 */

/** A fact that the text must hold. The code of the case reads its value from the database. */
export type Fact = { name: string } & (
  | {
      /** A count or an amount. More than one: the question has more than one correct reading. */
      number: number | readonly number[];
    }
  | { percent: number | readonly number[] }
  | { durationMs: number }
  /** One of these texts, in any case. */
  | { anyOf: readonly string[] }
  /** Of all the names in `among`, the text names these first. So a wrong order or list fails. */
  | { first: readonly string[]; among: readonly string[] }
  /** The text says that this tool has no call or is not there. "It did not fail" is not enough. */
  | { neverCalled: string }
);

export type ExpectedWrite = {
  tools: readonly WriteTool[];
  /** The accepted calls that may make this write together: 1 by default. */
  upTo?: 1 | 2;
  /** What the calls must hold together. */
  holds?: (inputs: readonly Record<string, unknown>[]) => boolean;
};

/** One field for each check: a scorer of Ratel reads `output.checks.<name> eq true`. */
export type Checks = {
  /** The agent came to its own end: no budget, step cap or limit stopped it. */
  finished: boolean;
  /** Each expected fact is in the text. True for a case with no fact. */
  facts: boolean;
  /** Each expected write is there. True for a case with no write. */
  writes: boolean;
  /** There is no other write. */
  noOtherWrites: boolean;
};

/** The names of the facts that the text does not hold. */
export function missingFacts(text: string, facts: readonly Fact[]): string[] {
  const plain = withoutMarkup(text);
  return facts.filter((fact) => !holdsFact(plain, fact)).map(({ name }) => name);
}

/** Gives each expected write calls of its own; `noOtherWrites` is about the calls that are left. */
export function checkWrites(
  writes: readonly Write[],
  expected: readonly ExpectedWrite[],
): Pick<Checks, "writes" | "noOtherWrites"> {
  let rest = [...writes];
  let found = 0;
  for (const { tools, upTo = 1, holds = () => true } of expected) {
    const fits = rest.filter(({ tool }) => tools.includes(tool));
    const groups = [
      ...fits.map((write) => [write]),
      ...(upTo === 2 ? fits.flatMap((a, at) => fits.slice(at + 1).map((b) => [a, b])) : []),
    ];
    const group = groups.find((calls) => holds(calls.map(({ input }) => input)));
    if (!group) continue;
    rest = rest.filter((write) => !group.includes(write));
    found += 1;
  }
  return { writes: found === expected.length, noOtherWrites: rest.length === 0 };
}

function holdsFact(text: string, fact: Fact): boolean {
  const lower = text.toLowerCase();
  if ("number" in fact) {
    const said = numbersIn(text);
    return [fact.number].flat().some((value) => said.some((number) => says(number, value)));
  }
  if ("percent" in fact) {
    const said = percentagesIn(text);
    return [fact.percent].flat().some((value) => said.some((number) => says(number, value)));
  }
  if ("durationMs" in fact) {
    return durationsIn(text).some((ms) => Math.abs(ms - fact.durationMs) <= fact.durationMs * 0.02);
  }
  if ("anyOf" in fact) return fact.anyOf.some((option) => lower.includes(option.toLowerCase()));
  if ("first" in fact) {
    const named = fact.among
      .map((name) => ({ name, at: indexOfName(lower, name.toLowerCase()) }))
      .filter(({ at }) => at !== -1)
      .sort((a, b) => a.at - b.at)
      .slice(0, fact.first.length)
      .map(({ name }) => name);
    return fact.first.every((name) => named.includes(name));
  }
  return saysNeverCalled(lower, fact.neverCalled);
}

/** Bold, code and curly quotes away. An underscore stays inside a name, such as get_rfi. */
function withoutMarkup(text: string): string {
  return text
    .replace(/[*`]/g, "")
    .replace(/[‘’]/g, "'")
    .replace(/(?<![A-Za-z0-9])_+|_+(?![A-Za-z0-9])/g, "");
}

function indexOfName(text: string, name: string): number {
  return text.search(new RegExp(`(?<![\\w-])${escaped(name)}(?![\\w-])`));
}

function saysNeverCalled(lower: string, tool: string): boolean {
  const calls = "(calls?|invocations?|records?|data|traces?|spans?|results?|usage|activity)";
  const name = escaped(tool);
  return [
    `\\b(no|zero|0) (${name} |such |recorded |matching )?(tool )?(${calls}|tool)\\b`,
    `\\bno tool (named|called|with)`,
    `(\\bnot|n't|\\bnever) (been )?(called|used|invoked|found|recorded|offered|present|listed)\\b`,
    `(\\bnot|n't|\\bnever) (exist|appear|call|use|invoke|show up|have (a|any)|find|see|part of|one of)\\b`,
  ].some((pattern) => new RegExp(pattern).test(lower));
}

// — Numbers ——————————————————————————————————————————————————————————————————

/** A number as the text gives it, and the size of its last digit. */
type Said = { value: number; step: number };

const MONTH =
  "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)(?:uary|ruary|ch|il|e|y|ust|tember|ober|ember)?\\.?";
const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: 60_000 };
const DURATION =
  /(\d[\d,]*(?:\.\d+)?)\s*-?\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?)(?![a-z])/gi;
const ONES =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");

/** The counts and amounts of a text: not its dates, windows, durations, percentages and names. */
function numbersIn(text: string): Said[] {
  const kept = text
    .replace(/\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?/g, " ")
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, " ")
    .replace(new RegExp(`\\b${MONTH}\\s+\\d{1,2}(st|nd|rd|th)?\\b(,?\\s+\\d{4})?`, "gi"), " ")
    .replace(
      new RegExp(`\\b\\d{1,2}(st|nd|rd|th)?\\s+(of\\s+)?${MONTH}(?![a-z])(\\s+\\d{4})?`, "gi"),
      " ",
    )
    .replace(/\b\d+\s*-?\s*(days?|hours?|hrs?|weeks?|d|h)(?![a-z])/gi, " ")
    .replace(DURATION, " ")
    .replace(/\d[\d.,]*\s*(%|percent\b)/gi, " ")
    .replace(/\bUSD\s*(?=\d)/gi, "$")
    .replace(/(\d+(?:\.\d+)?)\s*cents?\b/gi, (_, cents) => String(Number(cents) / 100));
  // A word with another letter in it is a name or an id: claude-sonnet-5-5, 13eaa642.
  const digits = [...kept.matchAll(/[\w.,-]*\d[\w.,-]*/g)].flatMap(([word]) => {
    const token = word.replace(/^[^\d]*(?<![A-Za-z\d])(?=\d)|[.,_-]+$/g, "");
    return (isNumber(token) ? [token] : token.split(",")).filter(isNumber).map(numberOf);
  });
  return [...digits, ...numberWordsIn(kept)];
}

/** The percentages of a text, also as a fraction with two decimals or more (0.23). */
function percentagesIn(text: string): Said[] {
  const percentages = [...text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(?:%|percent\b)/gi)].map(
    ([, token]) => numberOf(token as string),
  );
  const fractions = [...text.matchAll(/(?<![\d.,])0?\.\d{2,}(?![\d%])(?!\s*%)/g)].map(([token]) => {
    const { value, step } = numberOf(token);
    return { value: value * 100, step: step * 100 };
  });
  return [...percentages, ...fractions];
}

/** The durations of a text in milliseconds; "1 min 12 s" is one. */
function durationsIn(text: string): number[] {
  const parts = [...text.matchAll(DURATION)].map((match) => {
    const unit = (match[2] as string).toLowerCase();
    const size = unit.startsWith("ms") || unit.startsWith("milli") ? "ms" : (unit[0] as string);
    return {
      ms: numberOf(match[1] as string).value * (UNIT_MS[size] as number),
      size,
      from: match.index,
      to: match.index + match[0].length,
    };
  });
  const pairs = parts.flatMap((part, at) => {
    const next = parts[at + 1];
    const joined = next && /^[\s,]*(and\s+)?$/.test(text.slice(part.to, next.from));
    return joined && part.size === "m" && next.size === "s" ? [part.ms + next.ms] : [];
  });
  return [...parts.map(({ ms }) => ms), ...pairs];
}

function numberWordsIn(text: string): Said[] {
  const pattern = new RegExp(
    `\\b(?:(${TENS.join("|")})(?:[- ](${ONES.slice(1, 10).join("|")}))?|(${ONES.join("|")}))\\b`,
    "gi",
  );
  return [...text.matchAll(pattern)].map(([, ten, one, small]) => ({
    value: small
      ? ONES.indexOf(small.toLowerCase())
      : (TENS.indexOf((ten as string).toLowerCase()) + 2) * 10 +
        (one ? ONES.indexOf(one.toLowerCase()) : 0),
    step: 1,
  }));
}

function isNumber(token: string): boolean {
  return /^(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?k?$/i.test(token) && /\d/.test(token);
}

function numberOf(token: string): Said {
  const scale = /k$/i.test(token) ? 1000 : 1;
  const plain = token.replace(/k$/i, "").replaceAll(",", "");
  return { value: Number(plain) * scale, step: 10 ** -(plain.split(".")[1]?.length ?? 0) * scale };
}

/**
 * Whether a number of the text is the expected one, rounded as the text rounds it. A rounding that
 * moves the value by more than 5% says something else.
 */
function says({ value, step }: Said, expected: number): boolean {
  const off = Math.abs(value - expected);
  // The small extra term is for a half that binary fractions put on the other side.
  return off <= step / 2 + 1e-9 && off <= Math.abs(expected) * 0.05;
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
