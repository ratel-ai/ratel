import type { HarnessMethod } from "./index";
import { jsonReply } from "./reply";

/**
 * ACE: one model call reads runs and writes lessons (reflect), a second one puts the lessons in the
 * playbook (curate). Not built yet: its trainer is the work of its own milestone. The model calls
 * have their rows, their cost caps and their checks here.
 */
export const ace: HarnessMethod = {
  id: "ace",
  name: "ACE",
  kind: "playbook",
  trainer: null,
  calls: [
    {
      feature: "harness_ace_reflect",
      label: "Harness: ACE reflect",
      example: {
        system:
          "You read one run of an agent. Answer with the lessons that help the agent next time, each one short sentence.",
        user: "<ask>\nMove my flight to Friday.\n</ask>\n<result>\nThe agent changed the wrong booking: it did not look up the reference first.\n</result>",
        schema: {
          type: "object",
          properties: { lessons: { type: "array", items: { type: "string" } } },
          required: ["lessons"],
          additionalProperties: false,
        },
        maxTokens: 1024,
        read: (text) => firstText(jsonReply(text)?.lessons),
      },
    },
    {
      feature: "harness_ace_curate",
      label: "Harness: ACE curate",
      example: {
        system:
          "You keep a playbook of lessons for an agent. Answer with the texts to add. Leave out a lesson that the playbook already has.",
        user: "<playbook>\n- Answer in the language of the person.\n</playbook>\n<lessons>\n- Look up the booking reference before you change a booking.\n</lessons>",
        schema: {
          type: "object",
          properties: { add: { type: "array", items: { type: "string" } } },
          required: ["add"],
          additionalProperties: false,
        },
        maxTokens: 1024,
        read: (text) => firstText(jsonReply(text)?.add),
      },
    },
  ],
};

function firstText(value: unknown): string | null {
  const first = Array.isArray(value) ? value[0] : null;
  return typeof first === "string" && first.trim() ? first : null;
}
