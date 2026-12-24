import { costFor, ratelBudgetCostFor } from "@/lib/ingest/pricing";
import type { StepUsage } from "./model";

/**
 * What one model call of an agent costs, in USD. The list price comes first: a run reads and
 * writes the prompt cache at each step, and the frozen budget rates hold no write rate for some
 * models and an old read rate for others. A model that only the budget rates name (they match by
 * prefix) keeps those, with a write at 1.25 times the input as Claude bills it, so its budget
 * still holds.
 */
export function agentCallCostUsd(model: string, usage: StepUsage): number {
  const written = usage.cacheWriteTokens ?? 0;
  const tokens = {
    input_tokens: usage.inputTokens,
    output_tokens: usage.outputTokens,
    cached_tokens: usage.cachedTokens,
  };
  return (
    costFor(model, { ...tokens, cache_write_tokens: written }) ??
    ratelBudgetCostFor(model, { ...tokens, input_tokens: usage.inputTokens + written / 4 }) ??
    0
  );
}
