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
  usage: ModelCallUsage,
  config: Pick<Config, "modelVendor"> = getConfig(),
): number {
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  const cachedTokens = usage.cachedTokens ?? 0;
  const cacheWriteTokens = usage.cacheWriteTokens ?? 0;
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

/**
 * The most that a call with at most this many tokens costs, however the provider splits its input.
 * A write to the cache costs more than a fresh token. A price of the deployment can have a read
 * that costs even more.
 */
export function agentCallMost(
  model: string,
  inputTokens: number,
  outputTokens: number,
  config?: Pick<Config, "modelVendor">,
): number {
  const written = { inputTokens, outputTokens, cacheWriteTokens: inputTokens };
  const read = { inputTokens, outputTokens, cachedTokens: inputTokens };
  return Math.max(agentCallCost(model, written, config), agentCallCost(model, read, config));
}
