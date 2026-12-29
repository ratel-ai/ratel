import type { Trial } from "@/lib/views/evals/domain/experiment";
import type { CaseScore, VariantScore } from "./types";

/** The score of a variant from its cases, the same for each evaluator. Pure. */

/** What a method reads of an answer. */
export const OUTPUT_CHARS = 2_000;

/** `measured`: the cost and the time of each valid trial. */
export function variantScoreOf(
  cases: CaseScore[],
  measured: ReadonlyArray<{ costUsd: number | null; latencyMs: number | null }>,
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
    cases,
  };
}

/**
 * Why the trials of a case have their result, in the words of the agent and of the scorers. A
 * method learns from this text, so it says that the rule was broken: a name such as "The reply does
 * not mention X" alone reads as what was wrong, and the method learned the opposite of the rule.
 */
export function reasonsOf(trials: ReadonlyArray<Pick<Trial, "reason" | "scorers">>): string[] {
  const reasons = trials.flatMap(({ reason, scorers }) => [
    ...(reason ? [reason] : []),
    ...scorers.flatMap(({ name, status, reason: why }) =>
      status === "fail" ? [`The run broke the rule "${name}". ${why}`] : [],
    ),
  ]);
  return [...new Set(reasons)];
}

function meanOf(values: ReadonlyArray<number | null>): number | null {
  const known = values.filter((value) => value !== null);
  return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
}
