import { z } from "zod";
import { jsonAtMost, CLOUD_REMOTE_LIMITS as L } from "./common";

/**
 * `POST /simulate`: the `SimulatorModelPort` (`contracts/simulator-model.ts`) on the wire. The
 * client redacts the args and the examples before it sends them. The prompt stays in Cloud.
 */
export const simulateRequestSchema = z.object({
  tool: z.string().min(1).max(200),
  args: jsonAtMost(L.simulateValueBytes),
  schema: jsonAtMost(L.simulateValueBytes),
  description: z.string().max(8192).nullable(),
  notes: z.string().max(8192).nullable(),
  /** Recorded calls, nearest first. */
  examples: z
    .array(
      z.object({
        args: jsonAtMost(L.simulateValueBytes),
        result: jsonAtMost(L.simulateValueBytes),
      }),
    )
    .max(L.simulateExamples),
});

export type SimulateRequest = z.infer<typeof simulateRequestSchema>;

export const simulateResponseSchema = z.object({
  result: jsonAtMost(L.simulateResultBytes),
  /** What the call cost the organization, in USD. */
  usage: z.object({
    usd: z.number().nonnegative(),
    inputTokens: z.number().int().nonnegative().optional(),
    outputTokens: z.number().int().nonnegative().optional(),
  }),
});

export type SimulateResponse = z.infer<typeof simulateResponseSchema>;
