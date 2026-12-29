import type { HarnessFeatureId } from "@/lib/readings/models/features";
import type { HarnessTrainer } from "../trainer";
import type { CandidateKind, HarnessMethodId } from "../types";
import { ace } from "./ace";
import { gepa } from "./gepa";

/**
 * The registry of the learning methods. A method is one file (or folder) beside this one, and its
 * milestone fills only that. Nothing else in the module names a method.
 */
export type HarnessMethod = {
  id: HarnessMethodId;
  /** The method's name, as a person reads it. */
  name: string;
  kind: CandidateKind;
  /** Null: the method is not built yet, and a run that names it is refused. */
  trainer: (() => HarnessTrainer) | null;
  /** Its model calls, each with the example of the live feature check. */
  calls: readonly MethodCall[];
};

/** One model call of a method, on one small example that a working model gets right. */
export type MethodCall = {
  feature: HarnessFeatureId;
  label: string;
  example: {
    system: string;
    user: string;
    schema: Record<string, unknown>;
    maxTokens: number;
    /** What the method reads out of the answer, in a few words, or null when it cannot use it. */
    read: (text: string) => string | null;
  };
};

export const HARNESS_METHODS: Readonly<Record<HarnessMethodId, HarnessMethod>> = { gepa, ace };

export function isHarnessMethod(id: string): id is HarnessMethodId {
  return Object.hasOwn(HARNESS_METHODS, id);
}
