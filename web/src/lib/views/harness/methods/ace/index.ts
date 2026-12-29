import type { HarnessMethod } from "../index";
import { curateRequest, readAdditions, readReflection, reflectRequest } from "./prompts";
import { createAceTrainer } from "./trainer";

/**
 * ACE (arXiv 2510.04618): one model call reads a run and writes lessons (reflect), a second one
 * says which lessons the playbook does not have yet (curate). `trainer.ts` has the loop.
 */
export const ace: HarnessMethod = {
  id: "ace",
  name: "ACE",
  kind: "playbook",
  trainer: createAceTrainer,
  calls: [
    {
      feature: "harness_ace_reflect",
      label: "Harness: ACE reflect",
      example: {
        ...reflectRequest({
          prompt: "You change flight bookings.",
          input: "Move my flight to Friday.",
          expected: null,
          result: {
            caseId: "example",
            result: "fail",
            reasons: [
              "The agent changed the wrong booking: it did not look up the reference first.",
            ],
            output: "Done, your flight is on Friday.",
            toolCalls: 'change_booking({"day":"Friday"}) -> {"changed":true}',
          },
          playbook: { items: [] },
        }),
        read: (text) => readReflection(text)?.lessons[0] ?? null,
      },
    },
    {
      feature: "harness_ace_curate",
      label: "Harness: ACE curate",
      example: {
        ...curateRequest(
          {
            items: [
              {
                id: "ace-1",
                text: "Answer in the language of the person.",
                helpful: 1,
                harmful: 0,
              },
            ],
          },
          ["Look up the booking reference before you change a booking."],
        ),
        read: (text) => readAdditions(text)?.[0] ?? null,
      },
    },
  ],
};
