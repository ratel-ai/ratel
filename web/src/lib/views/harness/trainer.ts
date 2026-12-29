import type { TextRequest } from "@/lib/contracts/models";
import type { HarnessFeatureId } from "@/lib/readings/models/features";
import type {
  CandidateKind,
  HarnessCase,
  HarnessMethodId,
  HarnessVariant,
  Playbook,
  VariantScore,
} from "./types";

/**
 * The interface of a learning method (ADR-0039), in the shape of Hermit's Evolver: `setup` once,
 * `step` until it says it is done, `finalize` once.
 *
 * A run works in short jobs and keeps the state between them, so the state is plain JSON. A step
 * can run again after a process stops: keep in the state what must not be paid for twice. An
 * evaluation in a sandbox takes minutes: when `evaluate` answers `pending`, a step keeps what it
 * proposed in its state and returns `next: "wait"`, and the same call answers the score later.
 *
 * A method never sees the test cases: only the arms run on them.
 */
export interface HarnessTrainer<State = unknown> {
  readonly method: HarnessMethodId;
  readonly kind: CandidateKind;
  setup(context: TrainerContext): Promise<State>;
  step(state: State, context: TrainerContext): Promise<TrainerStep<State>>;
  /** The best candidate, or null when the method found nothing better than the baseline. */
  finalize(state: State, context: TrainerContext): Promise<CandidateDraft | null>;
}

/** `continue`: step again. `wait`: step again in a later job. `finalize`: the training is over. */
export type TrainerStep<State> = {
  state: State;
  next: "continue" | "wait" | "finalize";
  /** With `finalize`: why the training is over. A run with no candidate shows it. */
  reason?: string;
};

export type CandidateDraft =
  | { kind: "prompt"; text: string; summary: string }
  | { kind: "playbook"; playbook: Playbook; summary: string };

export type TrainerContext = {
  runId: string;
  projectId: string;
  /** The same seed gives the same random choices. */
  seed: string;
  /** With no Catalog prompt the name is null and the text is empty: the agent has a prompt in its code. */
  baseline: { promptName: string | null; text: string };
  train: readonly HarnessCase[];
  validation: readonly HarnessCase[];
  /**
   * Scores a variant on some of the cases above. The same cases and variant are scored one time in
   * a run: a second call reads the first score. `refused` says why, for example the daily limit.
   */
  evaluate(cases: readonly HarnessCase[], variant: HarnessVariant): Promise<TrainerEvaluation>;
  /** One model call of the method, inside the cost cap of its feature and the daily budget. */
  complete(feature: HarnessFeatureId, request: TextRequest): Promise<TrainerReply>;
};

export type TrainerEvaluation =
  | { status: "pending" }
  | { status: "scored"; score: VariantScore }
  | { status: "refused"; message: string };

/** `costUsd` is what the call cost, never more than the cap of its feature. 0: no call was made. */
export type TrainerReply =
  | { ok: true; text: string; costUsd: number }
  | {
      ok: false;
      reason: "no_model" | "over_cap" | "budget" | "refused" | "cut_off";
      message: string;
      costUsd: number;
    };

/** The baseline's own prompt, with no playbook. */
export const BASELINE: HarnessVariant = { prompt: null, playbook: null };
