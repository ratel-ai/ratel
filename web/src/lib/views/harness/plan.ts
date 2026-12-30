import { createHash } from "node:crypto";
import { MAX_TEST_CASES, MAX_VALIDATION_CASES } from "./split";
import type { Attempt, ScoredCase } from "./trainer";
import type { CaseScore, VariantScore } from "./types";

/**
 * The choices of the training plan (ADR-0039, decision 7). Pure: the seed makes each random choice.
 * A run uses at most 8 × 10 + 2 × 20 = 120 agent answers to train, and 2 × 60 = 120 to test.
 */

/** The training cases that score each candidate. */
export const HARD_CASES = 10;
export const MAX_CANDIDATES = 8;
/** The candidates that the validation cases score. */
export const FINALISTS = 2;
/** What one training asks the agent for at most. */
export const MAX_TRAINING_ANSWERS = MAX_CANDIDATES * HARD_CASES + FINALISTS * MAX_VALIDATION_CASES;
/** The same for one run: to train, and then to test the baseline and the candidate. */
export const MAX_AGENT_ANSWERS = MAX_TRAINING_ANSWERS + 2 * MAX_TEST_CASES;
/** What the model calls of a method may cost in one training. */
export const MODEL_CAP_USD = 5;

/** The cases that failed first, and then the ones that passed. The seed decides the order in each. */
export function hardestFirst(cases: readonly ScoredCase[], seed: string): ScoredCase[] {
  const rank = (id: string) =>
    createHash("sha256")
      .update(JSON.stringify([seed, "hard", id]))
      .digest("hex");
  return cases
    .map((one) => ({ one, passed: one.score.result === "pass", rank: rank(one.case.id) }))
    .sort((a, b) => Number(a.passed) - Number(b.passed) || (a.rank < b.rank ? -1 : 1))
    .map(({ one }) => one);
}

/** The best candidates on the hard cases: of equal ones, the oldest first. */
export function finalistsOf(attempts: readonly Attempt[]): Attempt[] {
  return attempts.toSorted((a, b) => b.score.passed - a.score.passed).slice(0, FINALISTS);
}

export type Finalist = { attempt: Attempt; score: VariantScore };
export type Verdict = { finalist: Finalist; passed: number; before: number; of: number };

/** How a finalist did beside the recorded answers. Only the cases that both have a result for count. */
export function compare(finalist: Finalist, recorded: ReadonlyMap<string, CaseScore>): Verdict {
  const verdict = { finalist, passed: 0, before: 0, of: 0 };
  for (const { caseId, result } of finalist.score.cases) {
    const before = recorded.get(caseId)?.result ?? "invalid";
    if (result === "invalid" || before === "invalid") continue;
    verdict.of += 1;
    if (result === "pass") verdict.passed += 1;
    if (before === "pass") verdict.before += 1;
  }
  return verdict;
}

/** The most passes on the validation cases, then on the hard cases, then the first one. */
export function bestOf(verdicts: readonly Verdict[]): Verdict | undefined {
  return verdicts.toSorted(
    (a, b) =>
      b.passed - a.passed || b.finalist.attempt.score.passed - a.finalist.attempt.score.passed,
  )[0];
}
