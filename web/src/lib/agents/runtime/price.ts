import type { AgentModelConfig } from "@/lib/agents/config";
import { claudeBedrockProfile } from "@/lib/contracts/claude-bedrock";
import { costFor, ratelBudgetCostFor } from "@/lib/ingest/pricing";
import type { RunDeps } from "./run";

/**
 * What a model call of an agent costs, in USD, where `config` makes the call. On Bedrock the price
 * is the one of the regional profile that the call names (`bedrockTarget`), which can be above the
 * price of the Claude API.
 *
 * The list price comes first: a run reads and writes the prompt cache at each step, and the frozen
 * budget rates hold no write rate for some models and an old read rate for others. A model that
 * only the budget rates name (they match by prefix) keeps those, with a write at 1.25 times the
 * input as Claude bills it, so its budget still holds.
 */
export function agentCallPricer({
  provider,
  area = "eu",
}: Pick<AgentModelConfig, "provider" | "area">): RunDeps["price"] {
  return (model, usage) => {
    const profile = provider === "bedrock" ? claudeBedrockProfile(model, area) : null;
    const written = usage.cacheWriteTokens ?? 0;
    const tokens = {
      input_tokens: usage.inputTokens,
      output_tokens: usage.outputTokens,
      cached_tokens: usage.cachedTokens,
    };
    return (
      costFor(profile ?? model, { ...tokens, cache_write_tokens: written }) ??
      ratelBudgetCostFor(model, { ...tokens, input_tokens: usage.inputTokens + written / 4 }) ??
      0
    );
  };
}
