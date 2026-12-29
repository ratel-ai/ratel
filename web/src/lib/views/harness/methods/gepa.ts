import type { HarnessMethod } from "./index";
import { jsonReply } from "./reply";

/**
 * GEPA: a model reads how the prompt did on a few training cases and rewrites it; the rewrites that
 * score best on the validation cases stay. Not built yet: its trainer is the work of its own
 * milestone. The model call has its row, its cost cap and its check here.
 */
export const gepa: HarnessMethod = {
  id: "gepa",
  name: "GEPA",
  kind: "prompt",
  trainer: null,
  calls: [
    {
      feature: "harness_gepa_reflect",
      label: "Harness: GEPA reflect",
      example: {
        system:
          "You improve the system prompt of an agent. Read the prompt and what went wrong, and answer with the whole new prompt.",
        user: "<prompt>\nYou book flights.\n</prompt>\n<failure>\nThe agent changed a booking and did not ask the person to confirm.\n</failure>",
        schema: {
          type: "object",
          properties: { prompt: { type: "string", description: "The whole new prompt." } },
          required: ["prompt"],
          additionalProperties: false,
        },
        maxTokens: 1024,
        read: (text) => {
          const prompt = jsonReply(text)?.prompt;
          return typeof prompt === "string" && prompt.trim() ? prompt : null;
        },
      },
    },
  ],
};
