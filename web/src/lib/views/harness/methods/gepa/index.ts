import type { HarnessMethod } from "../index";
import { REFLECT_FEATURE, REFLECT_SCHEMA, REFLECT_SYSTEM, readPrompt } from "./reflect";
import { createGepaTrainer } from "./trainer";

/**
 * GEPA: a model reads how the prompt did on a few training cases and rewrites it; the rewrite that
 * passes the most validation cases is the candidate.
 */
export const gepa: HarnessMethod = {
  id: "gepa",
  name: "GEPA",
  kind: "prompt",
  trainer: () => createGepaTrainer(),
  calls: [
    {
      feature: REFLECT_FEATURE,
      label: "Harness: GEPA reflect",
      example: {
        system: REFLECT_SYSTEM,
        user: '<prompt>\nYou book flights.\n</prompt>\n<failure>\n{"why":["The agent changed a booking and did not ask the person to confirm."]}\n</failure>',
        schema: REFLECT_SCHEMA,
        maxTokens: 1024,
        read: readPrompt,
      },
    },
  ],
};
