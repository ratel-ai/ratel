import { type Config, getConfig } from "@/config";
import type { ModelUsage } from "@/lib/contracts/models";
import { costFor, type ModelPrice, ratelBudgetCostFor } from "@/lib/ingest/pricing";
import { getLogger } from "@/lib/platform/logger";
import { isClaudeModel } from "./vendors";

/**
 * What one of Ratel's own model calls counts against a budget (ADR-0018 §8). `MODEL_PRICES` is
 * read first: JSON of model id to `{ input, output, cachedInput? }` in dollars per million
 * tokens, where 0 is a price (a local model). Then the vendors' list prices, and Ratel's own rates
 * for Claude; a gateway's `anthropic/claude-sonnet-5.5` is priced as the model behind it, by
 * `MODEL_PRICES` too when it names that model and not the gateway's id. A model none of them prices is charged at the fallback rate, so an unknown hosted model can never run past a cap.
 */

/** Priced at this model's rate when a model has no price. The eval gate uses the same one. */
export const FALLBACK_PRICE_MODEL = "claude-opus-4-8";

/**
 * List prices of the vendors' default models for Ratel's own budgets, in dollars per million
 * tokens, from each vendor's pricing page (checked 2026-11-23). They are read before the customer
 * price table, so a change there does not move a budget. Base rates only: no long-context rates.
 */
const VENDOR_PRICES: Readonly<Record<string, ModelPrice>> = {
  "gpt-6.2-astra": { input: 8, output: 40, cachedInput: 0.4 },
  "gpt-6.2-sol": { input: 2, output: 10, cachedInput: 0.1 },
  "gpt-6-luna": { input: 0.1, output: 0.5, cachedInput: 0.01 },
};

const logger = getLogger("models/prices");
let warnedUnreadable = false;

function isRate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** The deployment's own prices from `MODEL_PRICES`; empty when unset or unreadable. */
export function priceOverrides(
  config: Pick<Config, "modelVendor"> = getConfig(),
): Record<string, ModelPrice> {
  const raw = config.modelVendor.prices;
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    parsed = null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    if (!warnedUnreadable) {
      warnedUnreadable = true;
      logger.warn({}, "MODEL_PRICES is not a JSON object of model id to price; ignored");
    }
    return {};
  }
  const out: Record<string, ModelPrice> = {};
  for (const [model, value] of Object.entries(parsed)) {
    if (value === null || typeof value !== "object") continue;
    const { input, output, cachedInput } = value as Record<string, unknown>;
    if (!isRate(input) || !isRate(output)) continue;
    out[model] = isRate(cachedInput) ? { input, output, cachedInput } : { input, output };
  }
  return out;
}

/** The Claude and OpenAI models a gateway serves, as the tables here name them; null for any other id. */
export function behindGateway(model: string): string | null {
  const [vendor, name, ...rest] = model.split("/");
  if (!name || rest.length > 0 || name.includes(":")) return null;
  if (vendor === "anthropic") return name.replaceAll(".", "-");
  return vendor === "openai" || vendor === "google" ? name : null;
}

/** Dollars this call counts against a budget. Never null: an unpriced model has the fallback rate. */
export function budgetCostFor(
  model: string,
  usage: ModelUsage,
  config: Pick<Config, "modelVendor"> = getConfig(),
): number {
  const cost = {
    input_tokens: usage.inputTokens,
    output_tokens: usage.outputTokens,
    cached_tokens: usage.cachedTokens,
  };
  const overrides = priceOverrides(config);
  if (overrides[model]) return costFor(model, cost, { overrides }) ?? 0;
  // A gateway's `vendor/model` costs what the model behind it does, unless it has its own price.
  const behind = behindGateway(model);
  if (behind) return budgetCostFor(behind, usage, config);
  const vendorPrice = VENDOR_PRICES[model];
  if (vendorPrice) return costFor(model, cost, { overrides: { [model]: vendorPrice } }) ?? 0;
  // Ratel's own rates match by prefix, which is right for a Claude snapshot and wrong for a
  // newer model of another vendor; those are priced by the customer table, by exact name.
  const known = isClaudeModel(model) ? ratelBudgetCostFor(model, cost) : costFor(model, cost);
  return (
    known ??
    ratelBudgetCostFor(FALLBACK_PRICE_MODEL, {
      input_tokens: usage.inputTokens,
      output_tokens: usage.outputTokens,
    }) ??
    0
  );
}
