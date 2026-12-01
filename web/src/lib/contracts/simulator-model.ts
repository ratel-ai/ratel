import type { UsageSubject } from "./usage-limits";

/**
 * The model of a simulated tool call (ADR-0004): it answers a call of a code agent's tool in a
 * sandbox run when no recorded call has the same arguments. The edition supplies the model and its
 * key. The core keeps the exact recorded match, the daily budget `tool_simulator` (it holds
 * `maxUsd` before the call and settles at `usage.usd` after it) and the model-call line.
 * Absent, a call with no exact recorded match is refused with `no_simulator_model`.
 */
export type SimulatorModelPort = {
  /** The provider and the model, on the model-call line. */
  provider: string;
  model: string;
  /** The most one answer to this request can cost, in USD: what the budget holds. */
  maxUsd(request: SimulatorModelRequest): number;
  /**
   * The simulated result of the call, and what the call cost. A failed call throws;
   * a call that was charged and gave no answer throws an error with a numeric `usd`.
   */
  answer(
    request: SimulatorModelRequest,
    subject: UsageSubject,
  ): Promise<{ result: unknown; usage: SimulatorModelUsage }>;
};

/** What the model reads to answer one call. The core redacted the args and the examples. */
export type SimulatorModelRequest = {
  tool: string;
  args: unknown;
  schema: unknown;
  description: string | null;
  /** What the builder wrote about the tool, or null. */
  notes: string | null;
  /** Up to 8 recorded calls, nearest first. */
  examples: ReadonlyArray<{ args: unknown; result: unknown }>;
};

export type SimulatorModelUsage = {
  usd: number;
  inputTokens?: number;
  outputTokens?: number;
};
