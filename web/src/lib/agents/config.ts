import { type Config, getConfig } from "@/config";

/**
 * Which model provider the agents call, with which credential and models. It follows the same
 * rule as the Claude client (`lib/readings/anthropic/client.ts`), so one setting decides where
 * customer data goes: `ANTHROPIC_BACKEND=bedrock` selects Bedrock and never reads the API key,
 * no backend with `ANTHROPIC_API_KEY` selects the Anthropic API, and anything else gives no
 * model. A Bedrock bearer token gives no model too: the calls stay signed by the task role.
 *
 * An agent run uses the cheap model for routine steps and the strong model for steps that need
 * judgment. Both keep Anthropic's model ids: the provider maps them.
 */

export type AgentModelProvider = "anthropic" | "bedrock";

export type AgentModelConfig = {
  provider: AgentModelProvider;
  /** The Anthropic API key; always unset on Bedrock. */
  apiKey: string | undefined;
  cheapModel: string;
  strongModel: string;
};

export const AGENT_MODEL_DEFAULTS = {
  cheap: "claude-haiku-5-5",
  strong: "claude-sonnet-5-5",
} as const;

/** The agents' model configuration, or null when this deployment has no model for them. */
export function agentModelConfig(
  config: Pick<Config, "anthropic" | "models"> = getConfig(),
): AgentModelConfig | null {
  const { backend, apiKey, bedrockBearerToken } = config.anthropic;
  const models = {
    cheapModel: config.models.agentCheap || AGENT_MODEL_DEFAULTS.cheap,
    strongModel: config.models.agentStrong || AGENT_MODEL_DEFAULTS.strong,
  };
  if (backend === "bedrock") {
    return bedrockBearerToken ? null : { provider: "bedrock", apiKey: undefined, ...models };
  }
  if (backend !== undefined || !apiKey) return null;
  return { provider: "anthropic", apiKey, ...models };
}
