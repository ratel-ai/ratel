import type { EditResult } from "@/lib/views/prompt-edits/domain/edit";
import { tooLarge } from "../../small-edit";
import type { Attempt, HarnessTrainer, TrainerContext, TrainerStep } from "../../trainer";
import type { CaseScore } from "../../types";
import { editPrompt, type Failure, type LastTry, readEdits, reflect } from "./reflect";

/**
 * GEPA (Agrawal et al., github.com/gepa-ai/gepa), cut to its cheapest part: a model reads the best
 * prompt until now and the hard cases that it fails, and changes a few lines of it. When the last try
 * did not do better, the model also reads that try and the cases that it broke, so it does not make
 * the same change again. The pipeline scores each prompt (`train.ts`).
 */

/** The answers in a row with no new prompt in them, or with one that is not a small edit. */
export const MAX_UNUSABLE = 3;

/** `refused`: why the last answer could not be used. The next call reads it. */
export type GepaState = { unusable: number; refused?: string };

export function createGepaTrainer(): HarnessTrainer<GepaState> {
  return { method: "gepa", kind: "prompt", setup: () => ({ unusable: 0 }), propose };
}

async function propose(state: GepaState, context: TrainerContext): Promise<TrainerStep<GepaState>> {
  const { baseline, attempts } = context;
  const ends = (reason: string) => ({ next: "end" as const, state, reason });
  if (!baseline.text.trim()) {
    return ends("The prompt has no stored text, so there is nothing to edit.");
  }
  const best = bestAttempt(context);
  const text = best ? textOf(best) : baseline.text;
  const bestScores = scoresOf(best, context);
  const failures = failuresOf(context, bestScores);
  if (failures.length === 0) return ends("The best prompt fails no hard case.");

  const last = attempts.at(-1);
  const lastScores = scoresOf(last, context);
  const lastTry: LastTry | null =
    last && last !== best
      ? {
          text: textOf(last),
          broke: failuresOf(context, lastScores).filter(
            ({ score }) => bestScores.get(score.caseId)?.result === "pass",
          ),
        }
      : null;
  const reply = await reflect(
    { prompt: text, failures, lastTry, refused: state.refused },
    context.complete,
  );
  if (!reply.ok) {
    return ["no_model", "over_cap", "budget"].includes(reply.reason)
      ? ends(reply.message)
      : { next: "wait", state };
  }
  const known = [baseline.text, ...attempts.map(textOf)];
  const edited = nextPrompt(text, reply.text, baseline.text, known);
  if (edited.ok) {
    const proposal = { kind: "prompt" as const, text: edited.text };
    return { next: "candidate", state: { unusable: 0 }, proposal };
  }
  const unusable = state.unusable + 1;
  return unusable >= MAX_UNUSABLE
    ? ends(`The model gave no usable edit in ${MAX_UNUSABLE} answers. ${edited.reason}`)
    : { next: "continue", state: { unusable, refused: edited.reason } };
}

/** The best prompt with the edits of the answer, or why they cannot be used. */
function nextPrompt(
  best: string,
  answer: string,
  live: string,
  known: readonly string[],
): EditResult {
  const edits = readEdits(answer);
  if (!edits) return { ok: false, reason: "The answer had no edit." };
  const edited = editPrompt(best, edits);
  if (!edited.ok) return edited;
  if (known.some((one) => one.trim() === edited.text.trim())) {
    return { ok: false, reason: "The edits give a prompt that was tried already." };
  }
  const reason = tooLarge({ kind: "prompt", text: edited.text }, { text: live, playbook: null });
  return reason ? { ok: false, reason } : edited;
}

/** The prompt that passes the most hard cases: of equal ones, the oldest. Null: the live prompt. */
function bestAttempt({ hard, attempts }: TrainerContext): Attempt | null {
  let best: Attempt | null = null;
  let passed = hard.filter(({ score }) => score.result === "pass").length;
  for (const attempt of attempts) {
    if (attempt.score.passed <= passed) continue;
    best = attempt;
    passed = attempt.score.passed;
  }
  return best;
}

/** The score of each hard case with this prompt. The live prompt has the ones of its recorded answers. */
function scoresOf(
  attempt: Attempt | null | undefined,
  { hard }: TrainerContext,
): ReadonlyMap<string, CaseScore> {
  const scores = attempt ? attempt.score.cases : hard.map(({ score }) => score);
  return new Map(scores.map((score) => [score.caseId, score]));
}

function failuresOf({ hard }: TrainerContext, scores: ReadonlyMap<string, CaseScore>): Failure[] {
  return hard.flatMap((one) => {
    const score = scores.get(one.case.id);
    return score?.result === "fail" ? [{ case: one.case, score }] : [];
  });
}

function textOf({ proposal }: Attempt): string {
  if (proposal.kind !== "prompt") throw new Error("GEPA makes prompts only");
  return proposal.text;
}
