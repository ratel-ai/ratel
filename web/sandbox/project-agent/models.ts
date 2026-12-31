import { defaultSettingsMiddleware, type LanguageModel, wrapLanguageModel } from "ai";
import { AGENT_MODEL_DEFAULTS, type AgentModelConfig } from "@/lib/agents/config";
import { NO_MODEL_TEXT } from "@/lib/agents/runtime/job";
import { type AgentModel, aiSdkAgentModel, languageModelFor } from "@/lib/agents/runtime/model";
import { costFor } from "@/lib/ingest/pricing";

/** The params of `ratel.yaml`, and the model of a run for them. */

/**
 * The default of the param `model`: the strong model of the code in the image. So the runs of two
 * images compare the models of their two commits.
 */
export const PRODUCTION = "production";
export const MODELS = [
  "claude-sonnet-5-5",
  "claude-sonnet-5-6",
  "claude-opus-5-6",
  "claude-haiku-5-5",
] as const;
/** `default` sends no effort, as production does: the API then uses the default of the model. */
export const EFFORTS = ["default", "low", "medium", "high"] as const;
type Effort = (typeof EFFORTS)[number];

/** The params as a run uses them: `model` is a real model id. */
export type RunParams = { model: string; effort: Effort };

/** A run that failed. `code` is the error code that Ratel shows. */
export class RunFailure extends Error {
  constructor(
    readonly code: "invalid_input" | "invalid_params" | "no_price" | "no_case" | "stale_case",
    message: string,
  ) {
    super(message);
  }
}

export function readParams(params: Record<string, unknown>): RunParams {
  const { model = PRODUCTION, effort = "default" } = params;
  if (typeof model !== "string" || !EFFORTS.includes(effort as Effort)) {
    throw new RunFailure("invalid_params", `Not a model and an effort: ${model}, ${effort}.`);
  }
  return {
    model: model === PRODUCTION ? AGENT_MODEL_DEFAULTS.strong : model,
    effort: effort as Effort,
  };
}

/** A model with no price would cost 0 USD, never meet its budget and pass each check on the cost. */
export function assertPriced(models: readonly string[]): void {
  for (const model of models) {
    if (costFor(model, { input_tokens: 1, output_tokens: 1 }) === null) {
      throw new RunFailure(
        "no_price",
        `The model ${model} has no price in web/src/lib/ingest/pricing.ts, so the cost of the run is unknown. Add its price and build the image again.`,
      );
    }
  }
}

/** Claude as in production, with the effort of the run on the calls that have tools. */
export function claudeModel(
  apiKey: string,
  { model, effort }: RunParams,
  modelFor: (config: AgentModelConfig, modelId: string) => LanguageModel = languageModelFor,
): AgentModel {
  const config: AgentModelConfig = {
    provider: "anthropic",
    apiKey,
    cheapModel: AGENT_MODEL_DEFAULTS.cheap,
    strongModel: model,
  };
  const production = aiSdkAgentModel(config, modelFor);
  if (effort === "default") return production;
  const middleware = defaultSettingsMiddleware({
    settings: { providerOptions: { anthropic: { effort } } },
  });
  const withEffort = aiSdkAgentModel(config, (from, modelId) =>
    wrapLanguageModel({ model: modelFor(from, modelId) as LanguageModelObject, middleware }),
  );
  return {
    // The triage and the steer-or-queue decision have no tools: they keep the call of production.
    step: (input) => (Object.keys(input.tools).length > 0 ? withEffort : production).step(input),
    decide: (input) => production.decide(input),
  };
}

/** No key (`ratel doctor`): one answer that says so, and no tool call. */
export const NO_MODEL: AgentModel = answering(NO_MODEL_TEXT);

type LanguageModelObject = Parameters<typeof wrapLanguageModel>[0]["model"];

/** A model that gives one text and calls no tool. */
export function answering(text: string): AgentModel {
  const usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
  return {
    step: async () => ({
      text,
      toolCalls: [],
      responseMessages: text ? [{ role: "assistant", content: text }] : [],
      finished: true,
      usage,
    }),
    decide: async () => ({ decision: "queue", usage }),
  };
}
