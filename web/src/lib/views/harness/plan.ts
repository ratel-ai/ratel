import { createHash } from "node:crypto";
import { changedCases } from "./changed-cases";
import { separation } from "./separation";
import { MAX_CHECK_CASES, MAX_TEST_CASES } from "./split";
import type { Attempt, ScoredCase } from "./trainer";
import type { ArmName, CaseResult, CaseScore, HarnessCase, VariantScore } from "./types";

/**
 * The choices of the training plan and of the test (ADR-0039, decisions 7 and 9). Pure: the seed makes
 * each random choice. A run uses at most 180 agent answers:
 *
 * - 3 × 10 to score the candidates on the hard cases.
 * - 30 to check the best one: the saved hard cases, a second try of the ones that it failed, and the
 *   validation cases.
 * - 2 × 60 to test. A result that is clear after 20 cases uses 2 × 20, so the run uses 100 at most.
 */

/** The training cases that score each candidate. */
export const HARD_CASES = 10;
export const MAX_CANDIDATES = 3;
/** What one training asks the agent for at most. */
export const MAX_TRAINING_ANSWERS = MAX_CANDIDATES * HARD_CASES + MAX_CHECK_CASES;
/** The same for one run: to train, and then to test the baseline and the candidate. */
export const MAX_AGENT_ANSWERS = MAX_TRAINING_ANSWERS + 2 * MAX_TEST_CASES;
/** The test looks at its result after this many cases, and can stop there. */
export const LOOKS = [20, 40, MAX_TEST_CASES] as const;
/** What the model calls of a method may cost in one training. */
export const MODEL_CAP_USD = 5;

/** A higher cost of each answer than this is a warning on the run. It refuses nothing. */
export const COST_WARNING = 0.1;

/** The cases that failed first, and then the ones that passed. The seed decides the order in each. */
export function hardestFirst(cases: readonly ScoredCase[], seed: string): ScoredCase[] {
  return shuffled(cases, ({ case: { id } }) => [seed, "hard", id]).sort(
    (a, b) => Number(a.score.result === "pass") - Number(b.score.result === "pass"),
  );
}

/** The best candidate on the hard cases: of equal ones, the oldest. */
export function bestAttempt(attempts: readonly Attempt[]): Attempt | undefined {
  return attempts.toSorted((a, b) => b.score.passed - a.score.passed)[0];
}

export type Verdict = { passed: number; before: number; of: number };

/** How a candidate did beside the recorded answers. Only the cases that both have a result for count. */
export function compare(score: VariantScore, recorded: ReadonlyMap<string, CaseScore>): Verdict {
  const verdict = { passed: 0, before: 0, of: 0 };
  for (const { caseId, result } of score.cases) {
    const before = recorded.get(caseId)?.result ?? "invalid";
    if (result === "invalid" || before === "invalid") continue;
    verdict.of += 1;
    if (result === "pass") verdict.passed += 1;
    if (before === "pass") verdict.before += 1;
  }
  return verdict;
}

/** The test cases in the order that the looks take them, so an early look is not only the oldest ones. */
export function testOrder(cases: readonly HarnessCase[], seed: string): HarnessCase[] {
  return shuffled(cases, ({ id }) => [seed, "test", id]);
}

/** The first look with more than `tested` cases. Null: the test has no more. */
export function nextLook(tested: number, all: number): number | null {
  if (tested >= all) return null;
  return Math.min(all, LOOKS.find((look) => look > tested) ?? all);
}

/**
 * Whether a look ends the test: the difference is proven, no result of the other cases can prove a
 * gain, or the candidate does not lead after two looks.
 */
export function isDecided(better: number, worse: number, tested: number, all: number): boolean {
  if (separation(better, worse) !== "close") return true;
  if (separation(better + all - tested, worse) !== "better") return true;
  return tested >= LOOKS[1] && better <= worse;
}

type Tested = { arm: ArmName; caseResults: readonly CaseResult[] | null };

/** The cases of the next look, or null when the test is over. */
export function lookAfter(arms: readonly Tested[], tested: number, all: number): number | null {
  const candidate = arms.find(({ arm }) => arm !== "baseline")?.arm;
  const changed = candidate && changedCases(arms, candidate);
  if (!changed || isDecided(changed.better.length, changed.worse.length, tested, all)) return null;
  return nextLook(tested, all);
}

function shuffled<T>(some: readonly T[], keyOf: (one: T) => readonly string[]): T[] {
  return some
    .map((one) => ({
      one,
      rank: createHash("sha256")
        .update(JSON.stringify(keyOf(one)))
        .digest("hex"),
    }))
    .sort((a, b) => (a.rank < b.rank ? -1 : 1))
    .map(({ one }) => one);
}
