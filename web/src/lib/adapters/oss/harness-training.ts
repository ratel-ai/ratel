import type { HarnessTrainingPort } from "@/lib/contracts/harness-training";

/** The core's answer: each organization may train, and nothing is charged. */
export const ossHarnessTraining: HarnessTrainingPort = {
  async mayTrain() {
    return { ok: true };
  },
  async recordRound() {},
};
