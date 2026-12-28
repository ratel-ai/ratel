import { type Config, getConfig } from "@/config";
import { type BedrockArea, bedrockAreaOf } from "@/lib/contracts/claude-bedrock";
import type { ClaudeBackend } from "@/lib/contracts/provider-routing";

/**
 * Which model provider the agents call, with which credential and models. It follows the same
 * rule as the Claude client (`lib/readings/anthropic/client.ts`), so one setting decides where
 * customer data goes: `ANTHROPIC_BACKEND=bedrock` (EU) or `bedrock-us` (US) selects Bedrock and
 * never reads the API key,
 * no backend with `ANTHROPIC_API_KEY` selects the Anthropic API, and anything else gives no
 * model. A Bedrock bearer token gives no model too: the calls stay signed by the task role.
 *
 * An agent run uses the cheap model for routine steps and the strong model for steps that need
 * judgment. Both keep Anthropic's model ids: the provider maps them.
 */

export type AgentModelProvider = "anthropic" | "bedrock";

export type AgentModelConfig = {
  provider: AgentModelProvider;
  /** The Bedrock geography the run calls; set on Bedrock only. */
  area?: BedrockArea;
  /** The Anthropic API key; always unset on Bedrock. */
  apiKey: string | undefined;
  cheapModel: string;
  strongModel: string;
};

export const AGENT_MODEL_DEFAULTS = {
  cheap: "claude-haiku-5-5",
  strong: "claude-sonnet-5-5",
} as const;

/**
 * The agents' model configuration, or null when this deployment has no model for them. `claude`:
 * the Claude backend of the organization the run is for (provider routing, ADR-0034), under the
 * same rules; null is none, and undefined is the backend the settings name.
 */
export function agentModelConfig(
  config: Pick<Config, "anthropic" | "models"> = getConfig(),
  claude?: ClaudeBackend | null,
): AgentModelConfig | null {
  const { backend, apiKey, bedrockBearerToken } = config.anthropic;
  const models = {
    cheapModel: config.models.agentCheap || AGENT_MODEL_DEFAULTS.cheap,
    strongModel: config.models.agentStrong || AGENT_MODEL_DEFAULTS.strong,
  };
  const chosen = claude !== undefined ? claude : backend === undefined ? "api" : backend;
  const area = chosen === null ? null : bedrockAreaOf(chosen);
  if (area) {
    return bedrockBearerToken ? null : { provider: "bedrock", area, apiKey: undefined, ...models };
  }
  if (chosen !== "api" || !apiKey) return null;
  return { provider: "anthropic", apiKey, ...models };
}

/** What the Agent page says before the first message when the agents have no model. */
export type AgentModelNotice = { title: string; lines: string[] };

/**
 * The Agent page's notice, or null when the agents have a model. It names what to set and, when a
 * setting stops the model, which one, never its value when that is a secret. The agents run on
 * Claude only: a `MODEL_PROVIDER` vendor runs the other features, not them.
 */
export function agentModelNotice(
  config: Pick<Config, "anthropic" | "models" | "modelVendor"> = getConfig(),
): AgentModelNotice | null {
  if (agentModelConfig(config)) return null;
  const { backend, bedrockBearerToken } = config.anthropic;
  const vendor = config.modelVendor.name;
  const lines = [
    "The agent runs on Claude. Set ANTHROPIC_API_KEY, or ANTHROPIC_BACKEND=bedrock for Claude on Bedrock.",
  ];
  const bedrock = backend !== undefined && bedrockAreaOf(backend) !== null;
  if (bedrock && bedrockBearerToken) {
    lines.push(
      "AWS_BEARER_TOKEN_BEDROCK is set. The agent signs its Bedrock calls with the AWS role, so remove the token.",
    );
  } else if (backend !== undefined && !bedrock) {
    lines.push(`ANTHROPIC_BACKEND=${backend} is not a backend the agent runs on.`);
  }
  lines.push(
    vendor
      ? `MODEL_PROVIDER=${vendor} runs the other features. It does not run the agent.`
      : "Other MODEL_PROVIDER vendors do not run the agent.",
  );
  return { title: "The agent has no model", lines };
}
