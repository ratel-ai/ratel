import { createPrompt } from "@/lib/catalog/agent-config/queries";
import { PROJECT_ID } from "@/lib/views/evals/tests/support";
import { HARNESS_METHODS, type HarnessMethod } from "../methods";
import type { HarnessDb } from "../queries";
import type { CandidateDraft, HarnessTrainer } from "../trainer";
import type { HarnessCase, HarnessMethodId } from "../types";

/** A project's prompt and a dummy method, for the tests of the Harness optimizer. */

export const BASE_TEXT = "You are a support agent.";

export async function seedPrompt(db: HarnessDb): Promise<{ id: string; version: number }> {
  const live = await createPrompt(
    { projectId: PROJECT_ID, name: "support", text: BASE_TEXT, status: "published" },
    db,
  );
  if (!live.ok) throw new Error(`the prompt is not made: ${live.reason}`);
  return { id: live.row.id, version: live.row.version };
}

export type DummyState = { proposed: boolean; scores: Array<number | null> };

/** One step that scores its draft on the validation cases, then the draft. It keeps what it saw. */
export function dummyTrainer(
  method: HarnessMethodId,
  draft: CandidateDraft,
  seen: { train: HarnessCase[]; validation: HarnessCase[]; setups: number },
): HarnessTrainer<DummyState> {
  return {
    method,
    kind: draft.kind,
    async setup({ train, validation }) {
      seen.setups += 1;
      seen.train = [...train];
      seen.validation = [...validation];
      return { proposed: false, scores: [] };
    },
    async step(state, context) {
      if (state.scores.length > 0) return { state, next: "finalize" };
      const evaluation = await context.evaluate(context.validation, {
        prompt: draft.kind === "prompt" ? { text: draft.text } : null,
        playbook: draft.kind === "playbook" ? draft.playbook : null,
      });
      if (evaluation.status === "pending") {
        return { state: { ...state, proposed: true }, next: "wait" };
      }
      const rate = evaluation.status === "scored" ? evaluation.score.passRate : null;
      return { state: { proposed: true, scores: [rate] }, next: "continue" };
    },
    async finalize() {
      return draft;
    },
  };
}

/** The registry with these trainers in place of the ones that are not built. */
export function methodsWith(
  trainers: Partial<Record<HarnessMethodId, HarnessTrainer>>,
): Record<HarnessMethodId, HarnessMethod> {
  const method = (id: HarnessMethodId): HarnessMethod => {
    const trainer = trainers[id];
    return { ...HARNESS_METHODS[id], trainer: trainer ? () => trainer : null };
  };
  return { gepa: method("gepa"), ace: method("ace") };
}
