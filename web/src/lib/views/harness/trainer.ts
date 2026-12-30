import type { TextRequest } from "@/lib/contracts/models";
import type { HarnessFeatureId } from "@/lib/readings/models/features";
import type {
  CandidateKind,
  CaseScore,
  HarnessCase,
  HarnessMethodId,
  HarnessVariant,
  Playbook,
  VariantScore,
} from "./types";

/**
 * The interface of a learning method (ADR-0039). A method only proposes candidates. The pipeline
 * (`train.ts`) scores each one, decides when to stop and chooses the winner, the same for each method.
 *
 * A run works in short jobs and keeps the state between them, so the state is plain JSON. A step can
 * run again after a process stops: make at most one model call in a step.
 *
 * A method never sees a validation case or a test case.
 */
export interface HarnessTrainer<State = unknown> {
  readonly method: HarnessMethodId;
  readonly kind: CandidateKind;
  /** `playbook`: the live one, which a run of the playbook goes on from. */
  setup(live: { playbook: Playbook | null }): State;
  /** Works on the next candidate, from the recorded answers and the candidates until now. */
  propose(state: State, context: TrainerContext): Promise<TrainerStep<State>>;
}

/** `continue`: ask again. `wait`: ask again in a later job. `end`: there is no other candidate. */
export type TrainerStep<State> =
  | { next: "continue" | "wait"; state: State }
  | { next: "candidate"; state: State; proposal: Proposal }
  | { next: "end"; state: State; reason: string };

export type Proposal = { kind: "prompt"; text: string } | { kind: "playbook"; playbook: Playbook };
/** `summary`: how it did on the validation cases, for the person who reads it. */
export type CandidateDraft = Proposal & { summary: string };

/** A case with the score of its recorded answer: `pass` or `fail`, never `invalid`. */
export type ScoredCase = { case: HarnessCase; score: CaseScore };
/** A candidate that the pipeline scored on the hard cases. */
export type Attempt = { proposal: Proposal; score: VariantScore };

export type TrainerContext = {
  /** The same seed gives the same random choices. */
  seed: string;
  /** With no Catalog prompt the name is null. The text is then the one that the traces share, or empty. */
  baseline: { promptName: string | null; text: string };
  train: readonly ScoredCase[];
  /** The training cases that score each candidate. */
  hard: readonly ScoredCase[];
  /** The candidates until now, the oldest first. */
  attempts: readonly Attempt[];
  /** One model call, inside the cap of its feature, the cap of the training and the daily budget. */
  complete(feature: HarnessFeatureId, request: TextRequest): Promise<TrainerReply>;
};

export type TrainerEvaluation =
  | { status: "pending" }
  | { status: "scored"; score: VariantScore }
  | { status: "refused"; message: string };

/**
 * `costUsd` is what the call cost, never more than the cap of its feature. 0: no call was made.
 * `failed`: the vendor gave an error, and may charge the call.
 */
export type TrainerReply =
  | { ok: true; text: string; costUsd: number }
  | {
      ok: false;
      reason: "no_model" | "over_cap" | "budget" | "refused" | "cut_off" | "failed";
      message: string;
      costUsd: number;
    };

/** The agent as it is: the prompt and the playbook that were live when the run started. */
export const BASELINE: HarnessVariant = { prompt: null, playbook: null };

/** The candidate in its part. The other part stays the live one. */
export function variantOf(proposal: Proposal): HarnessVariant {
  return proposal.kind === "prompt"
    ? { prompt: { text: proposal.text }, playbook: null }
    : { prompt: null, playbook: proposal.playbook };
}
