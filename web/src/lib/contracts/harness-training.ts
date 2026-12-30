import type { UsageSubject } from "./usage-limits";

/**
 * The one seam of an edition in the Harness optimizer (ADR-0004, ADR-0039): whether an organization
 * may train now, and what a round cost when it ended. The core knows no plan and no credit. The
 * monthly limit of a project is not here: a person sets it, and the core keeps it.
 */

export type HarnessRound = {
  /** Null: a measurement, which trains no part. */
  part: "prompt" | "playbook" | null;
  /** What the round costs at most, in USD. Null: the cost of an agent answer is not known. */
  maxCostUsd: number | null;
};

export type HarnessTrainingAnswer =
  | { ok: true }
  /** One sentence for the person who reads the Harness page. */
  | { ok: false; message: string };

export type HarnessRoundCost = {
  /** The run. A second call with the same one changes nothing. */
  reference: string;
  /** `measurement`: it trained nothing, and scored what each part adds. */
  kind: "training" | "measurement";
  costUsd: number;
};

export type HarnessTrainingPort = {
  /** Asked before a round starts, from a person or by itself. */
  mayTrain(subject: UsageSubject, round: HarnessRound): Promise<HarnessTrainingAnswer>;
  /**
   * The cost of a round that ended, with any end. When it throws, the core calls it again a minute
   * later, so it must accept the same reference more than one time.
   */
  recordRound(subject: UsageSubject, cost: HarnessRoundCost): Promise<void>;
};
