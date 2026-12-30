import { ossHarnessTraining } from "@/lib/adapters/oss/harness-training";
import { composition } from "@/lib/composition/ports";
import type { HarnessTrainingPort } from "@/lib/contracts/harness-training";

/** The edition's answer to who may train, else the core's. */
export function harnessTraining(): HarnessTrainingPort {
  return composition.harnessTraining ?? ossHarnessTraining;
}
