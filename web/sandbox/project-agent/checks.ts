import type { MessagePart, ToolCallPart } from "@/lib/agents/threads/types";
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
      /** One more reading, correct only when the text says both of its figures. */
      orPair?: WeekPair;
    }
  | { percent: number | readonly number[] }
  | { durationMs: number | readonly number[] }
  /** An hour of the day, from 0 to 23. A range of hours names its first one. */
  | { hour: number }
  /** One of these texts, in any case. */
  | { anyOf: readonly string[] }
  /** The text lists each of these names, and none of `not` in the same list or sentence after one. */
  | { list: readonly string[]; not: readonly string[] }
  /** The text says that this tool has no call or is not there. "It did not fail" is not enough. */
  | { neverCalled: string }
);

/** The runs of the last 7 days and of the 7 days before, both read in the same way. */
export type WeekPair = { last: number; before: number };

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
  /** No RQL query of the run failed. True for a case that does not check its queries. */
  noFailedQuery: boolean;
};

/** The RQL queries of a run, by the tool that ran them. */
export type RqlQueries = {
  /** The `run_rql` calls. */
  calls: number;
  failed: number;
  /** The `query_monitoring` calls with a query of kind `sql`: RQL too. */
  monitoringCalls: number;
  monitoringFailed: number;
  /** Each failed query, with its window: a wrong one is refused too. With no text: the args as JSON. */
  errors: { query: string; since?: unknown; until?: unknown; error: string }[];
};

/** The names of the facts that the text does not hold. */
export function missingFacts(text: string, facts: readonly Fact[]): string[] {
  const plain = withoutMarkup(text);
  return facts.filter((fact) => !holdsFact(plain, fact)).map(({ name }) => name);
}

type Range = readonly [least: number, most: number];

/**
 * What the database says of the calls of one tool, for each window that an answer can mean. A range
 * holds the readings of one window: "the last 30 days" can start at an hour or at a day.
 */
export type ToolFigures = {
  name: string;
  windows: readonly { calls: Range; failed: Range; rate: Range }[];
};

/**
 * The sentences whose failure figures of a tool fit no window of the database. It reads only a
 * sentence that names one tool, and no window but 7, 14 or 30 days: in the others it is not clear
 * what a figure belongs to. The judge reads the rest.
 */
export function wrongFigures(text: string, tools: readonly ToolFigures[], message = ""): string[] {
  const asked = percentagesIn(message).map(({ value }) => value);
  return withoutMarkup(text)
    .split(/\n|[.;!?](?=\s|$)/)
    .filter((sentence) => {
      const lower = sentence.toLowerCase();
      const [tool, ...others] = tools.filter(({ name }) => indexOfName(lower, name) !== -1);
      if (!tool || others.length > 0) return false;
      const claim = lower
        .replaceAll(tool.name, "TOOL")
        .replace(DATE_RANGE, " ")
        // "9/30 errors" is 9 of 30 calls, not 30 errors.
        .replace(/\b(\d+)\/(\d+) (?:errors?|failures?|failed)\b/g, "$1 of $2 calls failed");
      return !UNCLEAR.some((pattern) => pattern.test(claim)) && isWrong(claim, tool, asked);
    })
    .map((sentence) => sentence.trim());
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

/**
 * The RQL queries of a run, from the tool calls that its thread stores. A call failed when the app
 * says so on its part of the thread (`status`), so the eval and the product count the same.
 */
export function rqlQueries(parts: readonly MessagePart[]): RqlQueries {
  const tools = parts.filter((part) => part.type === "tool");
  const runRql = tools.filter(({ name }) => name === "run_rql");
  const monitoring = tools.filter(
    ({ name, args }) => name === "query_monitoring" && sqlTextOf(args) !== undefined,
  );
  const failed = ({ status }: ToolCallPart) => status === "error";
  return {
    calls: runRql.length,
    failed: runRql.filter(failed).length,
    monitoringCalls: monitoring.length,
    monitoringFailed: monitoring.filter(failed).length,
    errors: [...runRql, ...monitoring].filter(failed).map(({ args, summary }) => ({
      query: String(args.text || sqlTextOf(args) || JSON.stringify(args)),
      ...("since" in args ? { since: args.since } : {}),
      ...("until" in args ? { until: args.until } : {}),
      error: summary ?? "error",
    })),
  };
}

/** Which failed queries fail a case: each one, or only those of `run_rql`. */
export type CheckedQueries = boolean | "run_rql";

/** `queries` is absent on a stored output of a version that did not count them. */
export function checkQueries(queries: RqlQueries | undefined, checked: CheckedQueries): boolean {
  if (!checked) return true;
  return queries?.failed === 0 && (checked === "run_rql" || queries.monitoringFailed === 0);
}

/** The text of the first query of kind `sql` in the args of `query_monitoring`. */
function sqlTextOf({ query, queries }: Record<string, unknown>): string | undefined {
  const panels = Array.isArray(queries) ? queries.map((panel) => panel?.query) : [];
  const sql = [query, ...panels].find((one) => one?.kind === "sql");
  return sql && String(sql.text ?? "");
}

function holdsFact(text: string, fact: Fact): boolean {
  const lower = text.toLowerCase();
  if ("number" in fact) {
    const said = numbersIn(text);
    return (
      [fact.number].flat().some((value) => said.some((number) => says(number, value))) ||
      (fact.orPair !== undefined && saysPair(lower, fact.orPair))
    );
  }
  if ("percent" in fact) {
    const said = percentagesIn(text);
    return [fact.percent].flat().some((value) => said.some((number) => says(number, value)));
  }
  if ("durationMs" in fact) {
    const said = durationsIn(text);
    return [fact.durationMs]
      .flat()
      .some((expected) => said.some((ms) => Math.abs(ms - expected) <= expected * 0.02));
  }
  if ("hour" in fact) return saysHour(lower, fact.hour);
  if ("anyOf" in fact) return fact.anyOf.some((option) => lower.includes(option.toLowerCase()));
  if ("list" in fact) return listsOnly(lower, fact.list, fact.not);
  return saysNeverCalled(lower, fact.neverCalled);
}

const WEEKS = { last: "(?:last|past) 7 days", before: "7 days before|(?:previous|prior) 7 days" };
/** A whole number of the text: not an amount, and not a part of a longer number. */
const COUNT = "(?<![\\d.,$])(\\d[\\d,]*(?:\\.\\d+)?)";

/**
 * Each figure must stand next to its own week, as a number of runs, and with no other figure for that
 * week. Two loose numbers are not enough: they can be in the wrong order, or count something else.
 */
function saysPair(lower: string, pair: WeekPair): boolean {
  const last = runsOfWeek(lower, "last");
  const before = runsOfWeek(lower, "before");
  return (
    last.length > 0 &&
    before.length > 0 &&
    last.every(({ value }) => value === pair.last) &&
    before.every(({ value }) => value === pair.before) &&
    // "136 runs in the last 7 days and 129 in the 7 days before": one of them names the runs.
    [...last, ...before].some(({ named }) => named)
  );
}

/** Each figure that the text gives for a week. `named`: the text says that it counts runs. */
function runsOfWeek(lower: string, week: keyof typeof WEEKS): { value: number; named: boolean }[] {
  const name = `(?:${WEEKS[week]})`;
  const aside = "(?: \\([^()|\\n]*\\))?";
  const said = [
    `${COUNT}( runs)? (?:in|over|during) the ${name}\\b(?! (?:failed|errored))`,
    `\\b${name}${aside}(?: had| saw|:) ${COUNT}( runs)?(?=[.,;)](?!\\d)|\\s*(?:\\n|$)| and\\b| \\()`,
  ].flatMap((pattern) => [...lower.matchAll(new RegExp(pattern, "g"))]);
  // A table with a row for each week, and one with a column for each week.
  const rows = /^\|[^|\n]*\| *runs *\|/m.test(lower)
    ? [...lower.matchAll(new RegExp(`^\\| *(?:the )?${name}${aside} *\\| *${COUNT} *\\|`, "gm"))]
    : [];
  const columns = new RegExp(
    `^\\|[^|\\n]*\\| *${WEEKS.last}${aside} *\\| *(?:${WEEKS.before})${aside} *\\|`,
    "m",
  ).test(lower)
    ? [...lower.matchAll(new RegExp(`^\\| *runs *\\| *${COUNT} *\\| *${COUNT} *\\|`, "gm"))]
    : [];
  return [
    ...said.map(([, count, runs]) => ({ count, named: runs !== undefined })),
    ...rows.map(([, count]) => ({ count, named: true })),
    ...columns.map(([, last, before]) => ({ count: week === "last" ? last : before, named: true })),
  ].map(({ count, named }) => ({ value: numberOf(count as string).value, named }));
}

const DAY_TEXT = "(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2} [a-z]{3,9}|[a-z]{3,9} \\d{1,2})(?:,? \\d{4})?";
const DATE_RANGE = new RegExp(`${DAY_TEXT}\\s*(?:to|until|through|[-–])\\s*${DAY_TEXT}`, "g");
/** What makes it unclear to which tool or window a figure belongs. */
const UNCLEAR = [
  // A name with an underscore: another tool, which the database may not have.
  /\b[a-z]+_[a-z_]+\b/,
  /\bruns? (that|which|with)\b/,
  /\b(yesterday|today|hours?|daily|per day|since|(mon|tues|wednes|thurs|fri|satur|sun)day)\b/,
  /\b(last|past|previous) (?!(7|14|30|seven|thirty) )(\w+ )?(days?|weeks?)\b/,
  /\d{4}-\d{2}-\d{2}/,
  /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d|\d (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/,
];
/** A failure of one kind: a part of the failures. */
const CAUSE = /\b(with|because|due|after|at|by|from|time(d )?-?outs?|50\d)\b/;

/**
 * "TOOL will get 503 errors from the service": what the tool or its service does, not how many times
 * it did. After the code comes the end, or a source, a condition or another behavior.
 */
const STATUS_BEHAVIOR =
  /\b((?:TOOL|service|server|api) (?:(?:will|would|can|could|may|might) (?:get|return|(?:fail|answer|respond) with)|returns|(?:fails|answers|responds) with)) (?:http |status )?(?:40[0134589]|42[29]|50[0234]) errors(?=\s*$|,? (?:from|during|when|while|if|until|because|after|or)\b)/;
/** What makes "503 errors" a possible count: a window, a total, a share or a comparison. */
const QUANTITY =
  /\b(last|past|previous|next|per|each|every|days?|weeks?|months?|years?|total|overall|all|most|more|than|many|half|thirds?|quarters?|fifths?|tenths?|majority|dozens?|hundreds?|thousands?|calls|requests|times?|rate|share|count|number|top|highest|so far|window|period|now)\b(?! out\b)/;

/**
 * The claim with no HTTP status code that reads as a count. "TOOL had 503 errors" can be a count, so
 * it stays: a code goes only when the sentence has no other figure and nothing to count with.
 */
function withoutStatusCodes(claim: string): string {
  const rest = claim.replace(STATUS_BEHAVIOR, "$1 errors");
  const counts =
    QUANTITY.test(rest) || numbersIn(rest).length > 0 || percentagesIn(rest).length > 0;
  return counts ? claim : rest;
}

function isWrong(claim: string, { windows }: ToolFigures, asked: readonly number[]): boolean {
  const rates = [
    /(?<!(?:above|over|below|under|than|from|exceeds?) (?:the |an? |its )*)\b(\d[\d.]*)\s*% (?:error|failure) rate(?! (?:budget|limit|threshold))/g,
    /(?:error|failure) rate(?: of TOOL)?(?: of| is| was|:)?(?: about| around)? ~?(\d[\d.]*)\s*%/g,
    /failed in (?:about |around |~)?(\d[\d.]*)\s*%/g,
    /(\d[\d.]*)\s*% of (?:its |the |all )*(?:TOOL )?calls (?:(?:of|to) TOOL )?failed/g,
  ].flatMap((pattern) => [...claim.matchAll(pattern)].map(([, said]) => numberOf(said as string)));
  const rateFits = ({ value, step }: Said) =>
    asked.includes(value) ||
    windows.some(
      ({ rate: [least, most] }) =>
        value + step / 2 >= least * 100 - 1e-9 && value - step / 2 <= most * 100 + 1e-9,
    );
  if (!rates.every(rateFits)) return true;

  const allFailed =
    /(?<!not )\b(every|all)( of)?( its| the)?( TOOL)? calls?( (of|to) TOOL)?( have| has| were)? (failed|errors)\b/;
  if (allFailed.test(claim) && !windows.some(({ rate: [, most] }) => most === 1)) return true;
  const partial = CAUSE.test(claim);
  const noFailure =
    /\b(no|zero|0) (errors?|failures?|failed calls)\b|\b(never|did not|didn't) fail/;
  if (noFailure.test(claim) && !partial && windows.every(({ failed: [least] }) => least > 0)) {
    return true;
  }

  // "failed 26 times", "26 failed": more than the most of each window.
  const most = Math.max(...windows.map(({ failed }) => failed[1]));
  const counts = withoutStatusCodes(claim).matchAll(
    /failed (\d[\d,]*) times|(?<!\bof (?:the |its |all )*)\b(\d[\d,]*) (?:failed|failures?|errors?)\b/g,
  );
  if ([...counts].some(([, a, b]) => numberOf((a ?? b) as string).value > most)) return true;

  // "failed in 9 of its 30 calls", "9 of 30 calls failed", "9 errors in 30 calls", "26 calls, all of them errors".
  const pairs = [
    ...[
      ...claim.matchAll(
        /(failed in )?\b(\d[\d,]*)( errors?| failures?| failed calls)? (?:of|in|out of) (?:its |the |all )*(\d[\d,]*) (?:TOOL )?calls?((?: (?:of|to) TOOL)?(?: have)? (?:failed|errored))?/g,
      ),
    ].map(([, before, some, errors, calls, after]) => ({
      some: numberOf(some as string).value,
      calls: numberOf(calls as string).value,
      failures: Boolean(before || errors || after),
    })),
    ...[
      ...claim.matchAll(
        /\b(\d[\d,]*) calls?,? (?:and )?(all (?:\d+ )?(?:of them )?(?:were |are |have )?(?:errors|failed))/g,
      ),
    ].map(([, calls]) => {
      const { value } = numberOf(calls as string);
      return { some: value, calls: value, failures: true };
    }),
  ];
  const [pair] = pairs;
  const [rate] = rates;
  if (pairs.length === 1 && pair?.failures && rates.length === 1 && rate && !partial) {
    if (Math.abs((pair.some / pair.calls) * 100 - rate.value) > 1) return true;
  }
  return pairs.some(
    ({ some, calls, failures }) =>
      !windows.some(
        ({ calls: [fewest, all], failed: [least, worst] }) =>
          calls >= fewest &&
          calls <= all &&
          (!failures || (some <= worst && (partial || some >= least))),
      ),
  );
}

/** Bold, code and curly quotes away. An underscore stays inside a name, such as get_rfi. */
function withoutMarkup(text: string): string {
  return text
    .replace(/^(\s*)\*\s/gm, "$1- ")
    .replace(/[*`]/g, "")
    .replace(/[‘’]/g, "'")
    .replace(/(?<![A-Za-z0-9])_+|_+(?![A-Za-z0-9])/g, "");
}

function indexOfName(text: string, name: string): number {
  return text.search(new RegExp(`(?<![\\w-])${escaped(name)}(?![\\w-])`));
}

function listsOnly(text: string, names: readonly string[], not: readonly string[]): boolean {
  if (!names.every((name) => indexOfName(text, name.toLowerCase()) !== -1)) return false;
  const named = (aside: string) =>
    names.some((name) => indexOfName(aside, name.toLowerCase()) !== -1);
  const parts = text
    // The items of a list that follow each other are one part.
    .replace(/\n\s*([-•]|\d+[.)])\s/g, ", ")
    // An aside with no expected name is about something else.
    .replace(/\([^()]*\)/g, (aside) => (named(aside) ? aside : " "))
    .split(/\n|[.;!?](?=\s|$)|\b(?:while|but|whereas)\b/);
  return parts.every((part) => {
    const starts = names
      .map((name) => indexOfName(part, name.toLowerCase()))
      .filter((at) => at >= 0);
    if (starts.length === 0) return true;
    const rest = part.slice(Math.min(...starts));
    return not.every((name) => indexOfName(rest, name.toLowerCase()) === -1);
  });
}

/** 13:00, 13h, "hour 13", "13 UTC", 1 PM, 1:00 pm. Not the end of a range: 12:00-13:00. */
function saysHour(lower: string, hour: number): boolean {
  const two = String(hour).padStart(2, "0");
  const half = `${hour % 12 || 12}(:00)? ?${hour < 12 ? "am" : "pm"}`;
  // A dash after a time makes a range. After a date with a space, it does not: "Dec 17 — 13:00".
  const start = "(?<![\\d:.]|(:\\d\\d|[ap]m|\\dh)( utc)? ?[-–—] ?|\\d[-–—]|\\bto )";
  return new RegExp(
    `${start}(${two}:00|(${two}|${hour})(h\\b| utc\\b)|${half}\\b)|\\bhour (${two}|${hour})\\b`,
  ).test(lower);
}

function saysNeverCalled(lower: string, tool: string): boolean {
  const calls = "(calls?|invocations?|records?|data|traces?|spans?|results?|usage|activity)";
  // "No calls failed" and "I found no record of a failure" say nothing about the calls: a word for a
  // failure in the same clause. "There is no such tool, so no failures" is another clause.
  const noFailure = "(?!((?! (?:so|and|or|which) )[^.;,!?(\\n])*\\b(fail|error))";
  const not = "(\\bnot|n't|\\bnever)";
  return [
    `\\b(no|zero|0) (${escaped(tool)} |such |recorded |matching )?(tool )?(${calls}|tool)\\b${noFailure}`,
    "\\bno tool (named|called|with)",
    `${not} (been )?(called|used|invoked|found|recorded|offered|present|listed|registered|declared|available|run|ran)\\b${noFailure}`,
    `${not} (exist|appear|call|use|invoke|show up|part of|one of|among)\\b`,
    `${not} (in|on) (the|your|our|this|its|any)\\b`,
    `${not} an? (\\w+ )?tool\\b`,
    `${not} (have|find|see)\\b${noFailure}`,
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
const PERCENT = "(?:%|percent\\b|per cent\\b|pct\\b)";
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
    .replace(new RegExp(`\\d[\\d.,]*\\s*${PERCENT}`, "gi"), " ")
    .replace(/\bUSD\s*(?=\d)|(?<=\d)\s*USD\b|(?<=\d)x\b/gi, " ")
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
  const pattern = new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)\\s*${PERCENT}`, "gi");
  const percentages = [...text.matchAll(pattern)].map(([, token]) => numberOf(token as string));
  const fractions = [...text.matchAll(/(?<![\d.,$])0?\.\d{2,}(?![\d%])(?!\s*%)/g)].map(
    ([token]) => {
      const { value, step } = numberOf(token);
      return { value: value * 100, step: step * 100 };
    },
  );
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
  const clock = [...text.matchAll(/(?<![\d:])(\d{1,2}):(\d{2})(?![\d:])/g)].map(
    ([, minutes, seconds]) => Number(minutes) * 60_000 + Number(seconds) * 1000,
  );
  // The unit can be in a label: a table column "Duration (ms)", or a field `duration_ms`.
  const label = /\(ms\)|_ms\b/i.test(text) ? 1 : /\((s|sec|seconds)\)/i.test(text) ? 1000 : null;
  const labelled = label === null ? [] : numbersIn(text).map(({ value }) => value * label);
  return [...parts.map(({ ms }) => ms), ...pairs, ...clock, ...labelled];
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
