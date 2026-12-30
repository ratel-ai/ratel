import { runInputOf } from "@/lib/views/evals/domain/case";
import { hardestFirst } from "../../plan";
import type { HarnessTrainer, TrainerContext, TrainerReply, TrainerStep } from "../../trainer";
import type { Playbook } from "../../types";
import { addLessons } from "./edits";
import { curateRequest, readAdditions, readLessons, reflectRequest } from "./prompts";

/**
 * ACE on the recorded answers. It reads the training cases batch by batch, the ones that failed
 * first: one model call for each case writes lessons (reflect), and one call for the batch says which
 * of them the playbook does not have yet (curate). The playbook after a batch is a candidate, so a
 * later one is longer than the one before it. The pipeline scores them (`train.ts`).
 *
 * It goes on from the live playbook, so a candidate has the live lessons and the new ones, and takes
 * the place of the live one. The recorded runs do not say which lesson helped. The counters of the
 * lessons stay at 0, and the scores of the candidates decide.
 */

/** The cases between two candidates. */
export const BATCH = 4;

export type AceState = {
  playbook: Playbook;
  /** The cases that ACE read, and the ones of the open batch. */
  read: number;
  inBatch: number;
  /** What the open batch taught. */
  lessons: string[];
};

type Step = TrainerStep<AceState>;

export function createAceTrainer(): HarnessTrainer<AceState> {
  const setup: HarnessTrainer<AceState>["setup"] = ({ playbook }) => ({
    playbook: playbook ?? { items: [] },
    read: 0,
    inBatch: 0,
    lessons: [],
  });
  return { method: "ace", kind: "playbook", setup, propose };
}

async function propose(state: AceState, context: TrainerContext): Promise<Step> {
  const readable = context.train.filter((one) => one.case.content !== null);
  const next = hardestFirst(readable, context.seed)[state.read];
  if (next && state.inBatch < BATCH) return reflect(state, next, context);
  if (state.lessons.length > 0) return curate(state, context);
  if (!next) return { next: "end", state, reason: "ACE read all recorded answers." };
  return { next: "continue", state: { ...state, inBatch: 0 } };
}

/** The Reflector: reads one case and the result of its recorded answer. */
async function reflect(
  state: AceState,
  { case: one, score }: TrainerContext["train"][number],
  context: TrainerContext,
): Promise<Step> {
  if (!one.content) throw new Error("ACE reads only cases with text");
  const request = reflectRequest({
    prompt: context.baseline.text,
    input: runInputOf(one.content),
    expected: one.content.expectedOutput,
    result: score,
    playbook: state.playbook,
  });
  const reply = await context.complete("harness_ace_reflect", { effort: "low", ...request });
  const stop = stopOf(state, reply);
  if (stop) return stop;
  const lessons = reply.ok ? (readLessons(reply.text) ?? []) : [];
  return {
    next: "continue",
    state: {
      ...state,
      read: state.read + 1,
      inBatch: state.inBatch + 1,
      lessons: [...state.lessons, ...lessons],
    },
  };
}

/** The Curator: says which lessons are new. Each one is an item of its own. */
async function curate(state: AceState, context: TrainerContext): Promise<Step> {
  const request = curateRequest(state.playbook, state.lessons);
  const reply = await context.complete("harness_ace_curate", { effort: "low", ...request });
  const stop = stopOf(state, reply);
  if (stop) return stop;
  const playbook = addLessons(state.playbook, (reply.ok && readAdditions(reply.text)) || []);
  const next = { ...state, playbook, inBatch: 0, lessons: [] };
  return playbook.items.length > state.playbook.items.length
    ? { next: "candidate", state: next, proposal: { kind: "playbook", playbook } }
    : { next: "continue", state: next };
}

/**
 * Null: go on. An answer that this case does not have (a refusal, a cut answer) teaches nothing, and
 * the next case can still teach something.
 */
function stopOf(state: AceState, reply: TrainerReply): Step | null {
  if (reply.ok) return null;
  if (reply.reason === "failed") return { next: "wait", state };
  return reply.reason === "no_model" || reply.reason === "budget"
    ? { next: "end", state, reason: reply.message }
    : null;
}
