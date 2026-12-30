import type { EvalScorer } from "@/lib/views/evals/domain/eval";
import type { Trial } from "@/lib/views/evals/domain/experiment";
import type { TrialRecord } from "@/lib/views/evals/domain/score";
import type { CaseScore, Tokens, VariantScore } from "./types";

/** The score of a variant from its cases, the same for each evaluator. Pure. */

/** What a method reads of an answer. */
export const OUTPUT_CHARS = 2_000;
/** What it reads of the tool calls of a trial, and of the arguments and the result of one. */
export const TOOL_CALLS_CHARS = 3_000;
const CALL_CHARS = 400;
/** What it reads of the question of a judge. */
const QUESTION_CHARS = 600;

/** `measured`: the cost, the time and the tokens of each valid trial. */
export function variantScoreOf(
  cases: CaseScore[],
  measured: ReadonlyArray<{ costUsd: number | null; latencyMs: number | null; tokens?: Tokens }>,
): VariantScore {
  const count = (result: CaseScore["result"]) =>
    cases.filter((score) => score.result === result).length;
  const [passed, failed] = [count("pass"), count("fail")];
  return {
    passed,
    failed,
    invalid: count("invalid"),
    passRate: passed + failed > 0 ? passed / (passed + failed) : null,
    costUsd: meanOf(measured.map(({ costUsd }) => costUsd)),
    latencyMs: meanOf(measured.map(({ latencyMs }) => latencyMs)),
    inputTokens: meanOf(measured.map(({ tokens }) => tokens?.input ?? null)),
    outputTokens: meanOf(measured.map(({ tokens }) => tokens?.output ?? null)),
    cases,
  };
}

/** What an evaluator knows of a case that ran. */
export type RanCase = {
  caseId: string;
  result: CaseScore["result"];
  trials: ReadonlyArray<Pick<Trial, "reason" | "scorers">>;
  scorers: readonly EvalScorer[];
  /** The trial that explains the result. Null: no trial of the case ran. */
  shown: { output: string | null; toolCalls: ToolCalls } | null;
};
type ToolCalls = TrialRecord["toolCalls"];

/** The score of a case with what a method learns from, the same for each evaluator. */
export function caseScoreOf({ caseId, result, trials, scorers, shown }: RanCase): CaseScore {
  // An agent that broke reports nothing, and that is not the same as "no tool".
  const known = shown && (shown.output !== null || shown.toolCalls.length > 0);
  return {
    caseId,
    result,
    reasons: reasonsOf(trials, scorers),
    output: shown?.output?.slice(0, OUTPUT_CHARS) ?? null,
    toolCalls: known ? toolCallsText(shown.toolCalls) : null,
    rules: trials.flatMap((trial) =>
      trial.scorers.map(({ name, status, reason }) => ({ name, status, reason })),
    ),
  };
}

/**
 * Why the trials of a case have their result, in the words of the agent and of the scorers. A
 * method learns from this text, so it says that the rule was broken, and what the judge was asked:
 * a name such as "The reply does not mention X" alone reads as what was wrong, and the method
 * learned the opposite of the rule.
 */
function reasonsOf(trials: RanCase["trials"], scorers: readonly EvalScorer[]): string[] {
  const questions = new Map(
    scorers.flatMap(({ id, definition }) =>
      definition.kind === "judge" ? [[id, definition.config.prompt] as const] : [],
    ),
  );
  const reasons = trials.flatMap(({ reason, scorers: results }) => [
    ...(reason ? [reason] : []),
    ...results.flatMap(({ scorerId, name, status, reason: why }) => {
      if (status !== "fail") return [];
      const question = questions.get(scorerId);
      const asked = question ? ` The judge was asked: "${cut(question, QUESTION_CHARS)}"` : "";
      return [`The run broke the rule "${name}".${asked} ${why}`];
    }),
  ]);
  return [...new Set(reasons)];
}

/** One line for each call, in order. It says how many calls it leaves out. */
function toolCallsText(calls: ToolCalls): string {
  if (calls.length === 0) return "The agent called no tool.";
  const lines: string[] = [];
  let chars = 0;
  for (const { name, arguments: args, result, error } of calls) {
    const answer = error === undefined ? textOf(result) : `error: ${error}`;
    const line = `${name}(${cut(textOf(args), CALL_CHARS)}) -> ${cut(answer, CALL_CHARS)}`;
    if (chars + line.length > TOOL_CALLS_CHARS) break;
    chars += line.length + 1;
    lines.push(line);
  }
  const left = calls.length - lines.length;
  return [...lines, ...(left > 0 ? [`[${left} more calls]`] : [])].join("\n");
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value) ?? "nothing");
}

function cut(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

function meanOf(values: ReadonlyArray<number | null>): number | null {
  const known = values.filter((value) => value !== null);
  return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
}
