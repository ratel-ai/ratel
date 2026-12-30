import { type ArmAnswers, NO_CONSENT } from "./arm-answers";
import type { HarnessArmResultRow } from "./schema";
import type { ArmName, CaseResult, RuleResult } from "./types";

/** The proof of a run: each test case with both answers and both verdicts. Pure. */

/** A captured text, or why it is not there. */
export type TextView = { text: string; missing: null } | { text: null; missing: string };

export type AnswerProof = {
  answer: TextView;
  result: CaseResult["result"];
  verdict: string;
  /** Why it has this verdict, one line for each eval rule. */
  reasons: string[];
};

/** `unscored`: one of the two answers has no valid score, so the case is not in the comparison. */
export type CaseChange = "better" | "worse" | "same" | "unscored";

export type CaseProof = {
  id: string;
  /** The turn in the traces that the case comes from. */
  href: string;
  change: CaseChange;
  question: TextView;
  before: AnswerProof;
  after: AnswerProof;
};

export type RunProof = {
  /** The ones that changed first: better, then worse. */
  cases: CaseProof[];
  counts: Record<CaseChange, number>;
};

const ORDER: readonly CaseChange[] = ["better", "worse", "same", "unscored"];
const VERDICTS: Record<CaseResult["result"], string> = {
  pass: "Passed",
  fail: "Failed",
  invalid: "Not scored",
};
const NO_REASON: Record<CaseResult["result"], string> = {
  pass: "It passed the eval rules.",
  fail: "It broke an eval rule. The reason is not shown.",
  invalid: "It could not be scored.",
};
const RULE_VERDICTS: Record<RuleResult["status"], string> = {
  pass: "Passed",
  fail: "Broke",
  not_scored: "No result for",
};

/** Null: one of the two arms has no score yet. */
export function proofOf(input: {
  arms: readonly Pick<HarnessArmResultRow, "arm" | "caseResults">[];
  answers: ReadonlyMap<ArmName, ArmAnswers>;
  /** What the person asked, by case. */
  questions: ReadonlyMap<string, string>;
  /** Whether the project lets Ratel read captured text. */
  readable: boolean;
  hrefOf: (caseId: string) => string;
}): RunProof | null {
  const { arms, answers, questions, readable, hrefOf } = input;
  const baseline = arms.find(({ arm }) => arm === "baseline");
  const candidate = arms.find(({ arm }) => arm !== "baseline");
  if (!baseline?.caseResults || !candidate?.caseResults) return null;
  const resultsAfter = new Map(candidate.caseResults.map((one) => [one.caseId, one.result]));
  const noQuestion = readable ? "The question of this case is not kept." : NO_CONSENT;
  const cases = baseline.caseResults.map(({ caseId, result: before }): CaseProof => {
    const after = resultsAfter.get(caseId) ?? "invalid";
    return {
      id: caseId,
      href: hrefOf(caseId),
      change: changeOf(before, after),
      question: textView(questions.get(caseId) ?? null, noQuestion),
      before: answerProof(before, answers.get("baseline"), caseId),
      after: answerProof(after, answers.get(candidate.arm), caseId),
    };
  });
  const count = (change: CaseChange) => cases.filter((one) => one.change === change).length;
  return {
    cases: ORDER.flatMap((change) => cases.filter((one) => one.change === change)),
    counts: {
      better: count("better"),
      worse: count("worse"),
      same: count("same"),
      unscored: count("unscored"),
    },
  };
}

/** The names of the eval rules that judged the answers. */
export function rulesOf(answers: ReadonlyMap<ArmName, ArmAnswers>): string[] {
  const all = [...answers.values()].flatMap((arm) => [...arm.values()]);
  return [...new Set(all.flatMap(({ rules }) => rules.map(({ name }) => name)))];
}

function changeOf(before: CaseResult["result"], after: CaseResult["result"]): CaseChange {
  if (before === "invalid" || after === "invalid") return "unscored";
  if (before === after) return "same";
  return after === "pass" ? "better" : "worse";
}

function answerProof(
  result: CaseResult["result"],
  answers: ArmAnswers | undefined,
  caseId: string,
): AnswerProof {
  const { output = null, missing, rules = [], reasons = [] } = answers?.get(caseId) ?? {};
  const lines =
    rules.length > 0
      ? rules.map(({ name, status, reason }) =>
          `${RULE_VERDICTS[status]} "${name}". ${reason}`.trim(),
        )
      : reasons;
  return {
    answer: textView(output, missing ?? "The run did not keep this answer."),
    result,
    verdict: VERDICTS[result],
    reasons: lines.length > 0 ? lines : [NO_REASON[result]],
  };
}

function textView(text: string | null, missing: string): TextView {
  return text === null ? { text: null, missing } : { text, missing: null };
}
