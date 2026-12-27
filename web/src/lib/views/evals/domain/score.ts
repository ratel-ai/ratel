import { createHash } from "node:crypto";
import {
  ATTRIBUTE_PREFIX,
  type CheckConfig,
  EQUALS_EXPECTED,
  OUTPUT_PATH,
  OUTPUT_PREFIX,
  TOOL_ARGUMENTS_PREFIX,
  type TrialCheckConfig,
} from "@/lib/contracts/check";
import { runCheck, sameValue } from "@/lib/views/scorers/check";
import type { ScorerTrace } from "@/lib/views/scorers/types";
import type { EvalScorer } from "./eval";

/** What one trial did: what the scorers read. */
export type TrialRecord = {
  output: unknown;
  toolCalls: ReadonlyArray<{ name: string; arguments: unknown; result?: unknown; error?: string }>;
  durationMs: number;
  /** Null when the agent did not report it. */
  costUsd: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
};

/** The answer of the judge, or why there is none. */
export type JudgeOutcome =
  | {
      status: "answered";
      passed: boolean;
      reason: string;
      notSeen?: string;
      confidence: number;
      model: string;
    }
  | { status: "not_scored"; code: JudgeRefusal; reason: string };
export type JudgeRefusal =
  | "not_configured"
  | "refused_budget"
  | "no_answer"
  | "call_failed"
  | "no_expected_answer";

export type ScorerResult = {
  scorerId: string;
  name: string;
  kind: EvalScorer["definition"]["kind"];
  gating: boolean;
  status: "pass" | "fail" | "not_scored";
  reason: string;
  /** What the judge did not see. It has no captured text, so a read with no reason has it too. */
  notSeen?: string;
  confidence?: number;
  model?: string;
};

export type TrialResult = "pass" | "fail" | "invalid";
export type TrialScore = {
  result: TrialResult;
  invalidReason: string | null;
  scorers: ScorerResult[];
};

/** A scorer as an experiment keeps it. */
export type ScorerSnapshot = EvalScorer & { hash: string };

/**
 * The result of a trial from its scorers. A gating scorer that fails makes it `fail`. Otherwise a
 * gating scorer with no result makes it `invalid`. An advisory scorer never changes it.
 * `expectedOutput` is the expected answer of the row, null when it has none.
 */
export function scoreTrial(
  trial: TrialRecord,
  scorers: readonly EvalScorer[],
  judged: ReadonlyMap<string, JudgeOutcome>,
  expectedOutput: string | null = null,
): TrialScore {
  const results = scorers.map((scorer) =>
    scoreOne(trial, scorer, judged.get(scorer.id), expectedOutput),
  );
  const gating = results.filter((result) => result.gating);
  const unscored = gating.find(({ status }) => status === "not_scored");
  if (gating.some(({ status }) => status === "fail")) {
    return { result: "fail", invalidReason: null, scorers: results };
  }
  if (unscored) {
    const invalidReason = `The gating scorer ${unscored.name} has no result: ${unscored.reason}`;
    return { result: "invalid", invalidReason, scorers: results };
  }
  return { result: "pass", invalidReason: null, scorers: results };
}

/** The result of a scorer that needs the expected answer of a row that has none. */
export const NO_EXPECTED_ANSWER = "The row has no expected answer.";

export function hasExpectedAnswer(expectedOutput: string | null): expectedOutput is string {
  return expectedOutput !== null && expectedOutput.trim() !== "";
}

/** The content hash of a definition. The order of the keys does not matter. */
export function definitionHash(definition: EvalScorer["definition"]): string {
  return createHash("sha256").update(canonical(definition)).digest("hex");
}

export function snapshotOf(scorer: EvalScorer): ScorerSnapshot {
  return { ...scorer, hash: definitionHash(scorer.definition) };
}

/** Runs one check of the shared contract on a trial. */
export function checkTrial(
  { op, ...rest }: TrialCheckConfig,
  trial: TrialRecord,
  expectedOutput: string | null = null,
): { status: ScorerResult["status"]; reason: string } {
  const actual = valueAt(rest.path, trial);
  if (op === EQUALS_EXPECTED) return checkExpected(rest.path, actual, expectedOutput);
  const config: CheckConfig = { ...rest, op };
  const words = `${config.path} ${config.op}${config.value === undefined ? "" : ` ${config.value}`}`;
  if (config.path === "tools" && (config.op === "eq" || config.op === "ne")) {
    // A tool name is a name, not a number: its exact text, so "01" is not the tool "1".
    const found = trial.toolCalls.some(({ name }) => name === String(config.value ?? ""));
    const status = found === (config.op === "eq") ? "pass" : "fail";
    return { status, reason: `${words}: the value is ${shown(actual)}.` };
  }
  const outcome = runOn(config, actual);
  if (outcome.status === "scored") {
    const status = outcome.score.passed ? "pass" : "fail";
    return { status, reason: `${words}: the value is ${shown(actual)}.` };
  }
  // The agent did not report its usage: that is no result. A missing answer or argument is.
  if (USAGE.has(config.path)) {
    return { status: "not_scored", reason: `The agent did not report ${config.path}.` };
  }
  return { status: "fail", reason: `${words}: the value is ${shown(actual)}.` };
}

/**
 * The exact comparison with the expected answer, which a row keeps as text. Two JSON objects or
 * lists compare as JSON values. All other values compare as `eq` compares one value, so a list
 * that only has the expected answer in it is not equal to it.
 */
function checkExpected(
  path: string,
  actual: unknown,
  expectedOutput: string | null,
): { status: ScorerResult["status"]; reason: string } {
  if (!hasExpectedAnswer(expectedOutput)) {
    return { status: "not_scored", reason: NO_EXPECTED_ANSWER };
  }
  try {
    const expectedJson = jsonContainer(expectedOutput);
    const actualJson = jsonContainer(actual);
    const same =
      expectedJson && actualJson
        ? canonical(expectedJson) === canonical(actualJson)
        : equalsText(path, actual, expectedOutput);
    const [left, right] = shownPair(expectedJson ?? expectedOutput, actualJson ?? actual);
    return {
      status: same ? "pass" : "fail",
      reason: `The expected answer is ${left}. The value of ${path} is ${right}.`,
    };
  } catch (error) {
    // The agent writes the output: its depth must not stop the scoring of the run.
    if (!(error instanceof RangeError)) throw error;
    return { status: "not_scored", reason: "The JSON is nested too deep to compare." };
  }
}

function equalsText(path: string, actual: unknown, expected: string): boolean {
  if (actual === undefined) return false;
  // A field can have the answer null. An output that is null is no answer.
  if (actual === null) return path !== OUTPUT_PATH && expected.trim() === "null";
  // An id or a postal code: 007 is not 7. The check `eq` of a fixed value has no such rule.
  if (hasLeadingZero(actual) || hasLeadingZero(expected)) {
    return typeof actual !== "object" && String(actual).trim() === expected.trim();
  }
  // A number loses the last digits of a large integer, such as an id.
  const left = largeInteger(actual);
  const right = largeInteger(expected);
  return left !== null && right !== null ? left === right : sameValue(actual, expected);
}

/** Whether the value is a text that starts with a zero and one more digit. */
function hasLeadingZero(value: unknown): boolean {
  return typeof value === "string" && /^\s*-?0\d/.test(value);
}

/** The exact integer of a text that a number cannot hold. Null for any other value. */
function largeInteger(value: unknown): bigint | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return /^-?\d+$/.test(text) && !Number.isSafeInteger(Number(text)) ? BigInt(text) : null;
}

/** The JSON object or list that the value is, or that its text holds. Null for any other value. */
function jsonContainer(value: unknown): object | null {
  if (typeof value === "object") return value;
  if (typeof value !== "string" || !/^\s*[[{]/.test(value)) return null;
  try {
    return JSON.parse(value) as object;
  } catch {
    return null;
  }
}

const USAGE: ReadonlySet<string> = new Set([
  "cost_usd",
  "input_tokens",
  "output_tokens",
  "total_tokens",
]);
const ORDER: ReadonlySet<string> = new Set(["gt", "gte", "lt", "lte"]);
const SHOWN_CHARS = 300;

function scoreOne(
  trial: TrialRecord,
  { id, name, gating, definition }: EvalScorer,
  judged: JudgeOutcome | undefined,
  expectedOutput: string | null,
): ScorerResult {
  const base = { scorerId: id, name, kind: definition.kind, gating };
  if (definition.kind === "check") {
    return { ...base, ...checkTrial(definition.config, trial, expectedOutput) };
  }
  if (!judged) return { ...base, status: "not_scored", reason: "The judge did not run." };
  if (judged.status === "not_scored") {
    return { ...base, status: "not_scored", reason: judged.reason };
  }
  const { passed, reason, notSeen, confidence, model } = judged;
  return {
    ...base,
    status: passed ? "pass" : "fail",
    reason,
    ...(notSeen ? { notSeen } : {}),
    confidence,
    model,
  };
}

/** An order on the values of some calls holds for each one. The other operators read the list. */
function runOn(config: CheckConfig, actual: unknown) {
  const run = (value: unknown) =>
    runCheck({ ...config, path: `${ATTRIBUTE_PREFIX}value` }, traceOf(value));
  if (!ORDER.has(config.op) || !Array.isArray(actual) || actual.length === 0) return run(actual);
  const outcomes = actual.map(run);
  return (
    outcomes.find((outcome) => outcome.status !== "scored" || !outcome.score.passed) ??
    run(actual[0])
  );
}

function valueAt(path: string, trial: TrialRecord): unknown {
  switch (path) {
    case "duration_ms":
      return trial.durationMs;
    case "cost_usd":
      return trial.costUsd;
    case "input_tokens":
      return trial.inputTokens;
    case "output_tokens":
      return trial.outputTokens;
    case "total_tokens":
      return trial.inputTokens === null || trial.outputTokens === null
        ? null
        : trial.inputTokens + trial.outputTokens;
    case "tools":
      return trial.toolCalls.map(({ name }) => name);
    case OUTPUT_PATH:
      return trial.output;
  }
  if (path.startsWith(OUTPUT_PREFIX)) return at(trial.output, path.slice(OUTPUT_PREFIX.length));
  if (path.startsWith(TOOL_ARGUMENTS_PREFIX)) {
    const rest = path.slice(TOOL_ARGUMENTS_PREFIX.length);
    // A tool name can have dots: the longest name with the argument is the tool.
    const tools = [...new Set(trial.toolCalls.map(({ name }) => name))]
      .filter((name) => rest.startsWith(`${name}.`))
      .sort((left, right) => right.length - left.length);
    for (const tool of tools) {
      const values = trial.toolCalls
        .filter(({ name }) => name === tool)
        .map((call) => at(call.arguments, rest.slice(tool.length + 1)))
        .filter((value) => value !== undefined);
      if (values.length > 0) return values;
    }
    return undefined;
  }
  return undefined;
}

function at(value: unknown, path: string): unknown {
  let current = value;
  for (const part of path.split(".")) {
    if (typeof current !== "object" || current === null || !Object.hasOwn(current, part)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/** The value as the one attribute of a trace, which the shared check engine reads. */
function traceOf(value: unknown): ScorerTrace {
  return {
    traceId: "",
    startedAt: new Date(0),
    durationMs: 0,
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    error: false,
    models: [],
    tools: [],
    agents: [],
    mcpServers: [],
    service: null,
    environment: null,
    attributes: { value },
  };
}

function shown(value: unknown): string {
  if (value === undefined) return "not there";
  const text = JSON.stringify(value) ?? "not there";
  return text.length > SHOWN_CHARS ? `${text.slice(0, SHOWN_CHARS)}…` : text;
}

/** Two values as text. Of long values, the part around the first place where they differ. */
function shownPair(left: unknown, right: unknown): [string, string] {
  const texts = [left, right].map((value) =>
    value === undefined ? "not there" : canonical(value),
  );
  const [a = "", b = ""] = texts;
  if (a === b || Math.max(a.length, b.length) <= SHOWN_CHARS) return [cut(a, 0), cut(b, 0)];
  let at = 0;
  while (a[at] === b[at]) at += 1;
  const start = Math.max(0, at - SHOWN_CHARS / 3);
  return [cut(a, start), cut(b, start)];
}

function cut(text: string, start: number): string {
  const end = start + SHOWN_CHARS;
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${text.length > end ? "…" : ""}`;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}
