import type { DecisionResult, DecisionClient as KitDecisionClient } from "@/lib/contracts/models";
import type { ModelCallPayer, ModelProvider } from "@/lib/contracts/telemetry";
import { choiceClient } from "./choice";
import type { ResolvedDecisionEngine } from "./engine";
import { type ChoiceRequest, decisionClient } from "./openai";
import { DECISION_VENDORS } from "./vendors";

/** What the caller decides about its calls; the vendor, address, key and model are the engine's. */
export interface EngineClientOptions {
  /** What the questions are for, on each `model_call` log line. */
  feature?: string;
  payer?: ModelCallPayer;
  timeoutMs?: number;
  /** Tries per HTTP request on a 5xx or a dropped connection. */
  attempts?: number;
  /** True waits out a 429 and retries (background work); false throws `rate_limited`. */
  retryRateLimit?: boolean;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export interface EngineClient extends Pick<KitDecisionClient, "model" | "decideChoice"> {
  /** The vendor on the `model_call` line. */
  readonly provider: ModelProvider;
  /** One question in the caller's own words, asked once. A refusal is a null answer. */
  ask(request: ChoiceRequest): Promise<DecisionResult>;
}

/**
 * The client of the vendor `resolveDecisionEngine` gave: its wire format, its model, and its name
 * on the log line. Build a decision client here and nowhere else, so a call never goes to one
 * vendor in another's format or under another's name.
 */
export function engineClient(
  engine: ResolvedDecisionEngine,
  options: EngineClientOptions = {},
): EngineClient {
  const { provider } = DECISION_VENDORS[engine.name];
  if (engine.name !== "openai") {
    const client = choiceClient({
      ...options,
      vendor: engine.name,
      baseUrl: engine.baseUrl,
      // The resolver gives no engine without a model for these vendors.
      model: engine.model ?? "",
      ...(engine.apiKey ? { apiKey: engine.apiKey } : {}),
    });
    return { provider, model: client.model, ask: client.ask, decideChoice: client.decideChoice };
  }
  const client = decisionClient({
    ...options,
    apiKey: engine.apiKey,
    baseUrl: engine.baseUrl,
    ...(engine.model ? { model: engine.model } : {}),
  });
  return {
    provider,
    model: client.model,
    decideChoice: client.decideChoice,
    async ask(request) {
      const { answer, inputTokens } = await client.ask(request);
      return { answer: answer === "refusal" ? null : answer, inputTokens };
    },
  };
}
