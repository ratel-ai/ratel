import { listModels, listPrompts } from "@/lib/catalog/agent-config/queries";
import {
  type ModelRecord,
  type PromptRecord,
  serializeModel,
  serializePrompt,
} from "@/lib/catalog/agent-config/serialize";
import { loadPriceBook } from "@/lib/ingest/model-pricing/price-book";
import { seenModels } from "@/lib/ingest/model-pricing/seen-models-cache";
import { priceFor } from "@/lib/ingest/pricing";
import { getDb } from "@/lib/platform/db/client";
import { loadOrFallback } from "@/lib/platform/resilient-read";

/**
 * The server reads behind the Prompts and Models pages and the Catalog home's two new branches.
 * The model reads add what the traces already know: the models the project's calls used in the
 * last 30 days and the price of each, so a person picks a model with its cost in view.
 */

/** USD per 1M tokens, as Settings › Model prices keeps it. */
export interface PricePerMillion {
  input: number;
  output: number;
}

export interface SeenModelOption {
  model: string;
  calls: number;
  price: PricePerMillion | null;
}

export interface ModelsPageData {
  models: ModelRecord[];
  /** The price of each saved model's id, by id; null when no price is known. */
  prices: Record<string, PricePerMillion | null>;
  /** The models the project's traces used in the last 30 days, most calls first. */
  seen: SeenModelOption[];
}

export async function loadPrompts(projectId: string): Promise<PromptRecord[]> {
  return (await listPrompts(projectId)).map(serializePrompt);
}

export async function loadModelsPage(projectId: string): Promise<ModelsPageData> {
  const db = getDb();
  const [rows, seen, book] = await Promise.all([
    listModels(projectId),
    // The suggestions and prices decorate the page; a failed read shows none rather than no page.
    loadOrFallback({
      operation: "agent_config_seen_models",
      distinctId: `project:${projectId}`,
      fallback: [],
      load: () => seenModels.get(projectId),
    }),
    loadOrFallback({
      operation: "agent_config_price_book",
      distinctId: `project:${projectId}`,
      fallback: null,
      load: () => loadPriceBook(projectId, db),
    }),
  ]);
  const price = (model: string): PricePerMillion | null => {
    const found = priceFor(model, book);
    return found ? { input: found.input, output: found.output } : null;
  };
  const models = rows.map(serializeModel);
  return {
    models,
    prices: Object.fromEntries(models.map((record) => [record.model, price(record.model)])),
    seen: [...seen]
      .sort((a, b) => b.calls - a.calls)
      .map((row) => ({ model: row.model, calls: row.calls, price: price(row.model) })),
  };
}
