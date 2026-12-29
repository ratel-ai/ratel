import { type Config, getConfig } from "@/config";
import { costFor } from "@/lib/ingest/pricing";
import type { ModelCallUsage } from "@/lib/platform/model-call";
import { behindGateway, budgetCostFor, priceOverrides } from "@/lib/readings/models/prices";

/**
 * What a model call of the reference agent costs, in USD. `inputTokens` holds each token of the
 * prompt: the fresh ones, those read from the cache and those written to it (`anthropicUsage`).
 *
 * `MODEL_PRICES` of the deployment comes first, as in each budget of Ratel. Then the list price: the
 * frozen budget rates have no write rate for some models and an old read rate for others. A model
 * that has only a budget rate keeps it. A price with no write rate bills a write at 1.25 times the
 * input, as Claude does.
 */
export function agentCallCost(
  model: string,
  { inputTokens = 0, outputTokens = 0, cachedTokens = 0, cacheWriteTokens = 0 }: ModelCallUsage,
  config: Pick<Config, "modelVendor"> = getConfig(),
): number {
  const name = behindGateway(model) ?? model;
  const own = priceOverrides(config);
  const listed =
    own[model] || own[name]
      ? null
      : costFor(name, {
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          cached_tokens: cachedTokens,
          cache_write_tokens: cacheWriteTokens,
        });
  return (
    listed ??
    budgetCostFor(
      model,
      { inputTokens: inputTokens + cacheWriteTokens / 4, outputTokens, cachedTokens },
      config,
    )
  );
}

/** The usage with the highest cost for this many tokens: a write to the cache is the dearest input. */
export function mostOf(inputTokens: number, outputTokens: number): ModelCallUsage {
  return { inputTokens, outputTokens, cacheWriteTokens: inputTokens };
}
