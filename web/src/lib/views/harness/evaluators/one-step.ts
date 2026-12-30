import type { UsageSubject } from "@/lib/contracts/usage-limits";
import type { RecordedStep } from "@/lib/views/eval-gate/one-step";
import type { CaseContent } from "@/lib/views/evals/domain/case";
import type { EvalScorer } from "@/lib/views/evals/domain/eval";
import { buildPredefined } from "@/lib/views/evals/domain/predefined-scorers";
import type { JudgeDeps } from "@/lib/views/evals/judge";
import { scoreRecord } from "@/lib/views/evals/score-record";
import type { CaseScore } from "../types";
import { caseScoreOf } from "../variant-score";

/**
 * The score of one step of a long task (ADR-0039). It says that the next action is right. It does
 * not say that the whole task succeeds. A recorded step and a new one get the same question.
 */

/** Added to the question of a judge: alone, it asks about an answer that a step does not have yet. */
const STEP_RULE =
  "The output is only the next step of a longer task, so do not expect a finished task. Say yes when this step is the right one at this point.";
const NOT_RUN = "(not run: only this step is scored)";
/** What the judge reads of the words of the agent before the step. */
const SAID_CHARS = 2_000;

/**
 * The first scorer that needs the final answer of the task, or null when one step is enough. A check
 * reads the output, the calls or the cost of the whole task. A comparison needs the final answer.
 */
export function needsWholeTask(
  scorers: readonly EvalScorer[],
  { expectedOutput }: Pick<CaseContent, "expectedOutput">,
): EvalScorer | null {
  const comparison = buildPredefined("matches_expected", {});
  return (
    scorers.find(
      ({ definition }) =>
        definition.kind !== "judge" ||
        expectedOutput !== null ||
        (comparison.ok &&
          comparison.definition.kind === "judge" &&
          definition.config.prompt === comparison.definition.config.prompt),
    ) ?? null
  );
}

export async function scoreStep(
  subject: UsageSubject,
  caseId: string,
  content: CaseContent,
  { done, said }: Pick<RecordedStep, "done" | "said">,
  next: Pick<RecordedStep, "text" | "calls">,
  scorers: readonly EvalScorer[],
  judge: JudgeDeps,
): Promise<CaseScore> {
  const asked = scorers.map((scorer): EvalScorer => {
    const { definition } = scorer;
    if (definition.kind !== "judge") return scorer;
    const prompt = `${definition.config.prompt} ${STEP_RULE}`;
    return { ...scorer, definition: { ...definition, config: { ...definition.config, prompt } } };
  });
  const names = next.calls.map(({ name }) => name).join(", ");
  const output = [
    ...(said.length > 0
      ? [`Before this step the agent said:\n${said.join("\n").slice(-SAID_CHARS)}`]
      : []),
    `The next step of the agent:\n${next.text.trim() || "(no text)"}`,
    ...(names ? [`It calls: ${names}. These are the last tool calls of the run.`] : []),
  ].join("\n\n");
  const toolCalls = [
    ...done.map(({ name, args, result, isError }) => ({
      name,
      arguments: args,
      ...(isError ? { error: result } : { result }),
    })),
    ...next.calls.map(({ name, args }) => ({ name, arguments: args, result: NOT_RUN })),
  ];
  const record = {
    output,
    toolCalls,
    durationMs: 0,
    costUsd: null,
    inputTokens: null,
    outputTokens: null,
  };
  const {
    result,
    invalidReason,
    scorers: results,
  } = await scoreRecord(subject, record, content, asked, judge);
  return caseScoreOf({
    caseId,
    result,
    trials: [{ reason: invalidReason, scorers: results }],
    scorers: asked,
    shown: { output, toolCalls },
  });
}
