import type { UsageSubject } from "@/lib/contracts/usage-limits";
import type { CaseContent } from "./domain/case";
import type { EvalScorer } from "./domain/eval";
import { needsExpected } from "./domain/predefined-scorers";
import {
  hasExpectedAnswer,
  type JudgeOutcome,
  NO_EXPECTED_ANSWER,
  scoreTrial,
  type TrialRecord,
  type TrialScore,
} from "./domain/score";
import { type JudgeDeps, judgeTrial } from "./judge";

/**
 * Scores what an agent did on a case: the judges, then the checks. A sandbox trial and a replay of
 * the Harness stand-in agent (ADR-0039) both use it, so their results mean the same.
 * `judgedOutput` is the output as a judge reads it, and only a judge asks for it.
 */
export async function scoreRecord(
  subject: UsageSubject,
  record: TrialRecord,
  content: Pick<CaseContent, "input" | "earlierTurns" | "expectedOutput">,
  scorers: readonly EvalScorer[],
  judge: JudgeDeps,
  judgedOutput: () => unknown = () => record.output,
): Promise<TrialScore> {
  const judged = new Map<string, JudgeOutcome>();
  // At the same time: a trial has a few judges, and each one can wait for its model.
  const judges = scorers.map(async ({ id, definition, ref }) => {
    if (definition.kind !== "judge") return;
    const compares = ref?.source === "predefined" && needsExpected(ref.key);
    if (compares && !hasExpectedAnswer(content.expectedOutput)) {
      const reason = NO_EXPECTED_ANSWER;
      judged.set(id, { status: "not_scored", code: "no_expected_answer", reason });
      return;
    }
    const outcome = await judgeTrial(
      subject,
      {
        question: definition.config.prompt,
        input: content.input,
        earlierTurns: content.earlierTurns,
        expectedOutput: content.expectedOutput,
        output: judgedOutput(),
        toolCalls: record.toolCalls,
      },
      judge,
    );
    judged.set(id, outcome);
  });
  await Promise.all(judges);
  return scoreTrial(record, scorers, judged, content.expectedOutput);
}
