import Anthropic from "@anthropic-ai/sdk";
import { bedrockCall } from "@/lib/ingest/bedrock-prices";
import { priceFor } from "@/lib/ingest/pricing";
import { anthropicBackend } from "@/lib/platform/anthropic-backend";
import { anthropicUsage, trackModelCall } from "@/lib/platform/model-call";
import { providersFor } from "@/lib/platform/provider-routing";
import { type ClaudeForFeature, claudeFor } from "@/lib/readings/models";
import { wellFormedJson } from "@/lib/readings/text/well-formed";

/** One call of the model of the reference agent. */
export type AgentModel = {
  name: string;
  /** What the list prices are multiplied by, at most, where this client calls. */
  priceFactor: number;
  /** It sends the request one time: the caller holds the cost of one call. */
  create(params: AgentRequest, signal: AbortSignal): Promise<AgentAnswer>;
};
// The shapes of Claude, for the loop. The kit has no chat adapter for Claude yet (ADR-0018), so
// this is the one file of the agent that knows the SDK.
export type AgentRequest = Omit<Anthropic.MessageCreateParamsNonStreaming, "model">;
export type AgentAnswer = Anthropic.Message;
export type AgentMessage = Anthropic.MessageParam;
export type AgentTool = Anthropic.Tool;
export type AgentToolResult = Anthropic.ToolResultBlockParam;

const FEATURE = "mcp_eval_agent";
const TIMEOUT_MS = 120_000;
/**
 * A regional endpoint of a cloud costs up to 10% more than the list price of Claude. The price of a
 * full Bedrock id has that already.
 */
const CLOUD_FACTOR = 1.1;

/** The model of the agent for an organization, by its provider routing (ADR-0034). Null: none. */
export async function claudeAgentModel(organizationId: string): Promise<AgentModel | null> {
  const { claude: backendOf } = await providersFor(organizationId);
  const claude = claudeFor(FEATURE, { claude: backendOf });
  return claude && agentModelOn(claude, organizationId);
}

/** The model of the agent on this client. */
export function agentModelOn(
  { client, model, backend }: ClaudeForFeature,
  organizationId?: string,
): AgentModel {
  const listed =
    (backend ?? anthropicBackend()) === "api" || (bedrockCall(model) && priceFor(model));
  return {
    name: model,
    priceFactor: listed ? 1 : CLOUD_FACTOR,
    create: (params, signal) =>
      trackModelCall(
        // No content: the text of the calls is of a customer, and the trial keeps it.
        {
          provider: "anthropic",
          model,
          feature: FEATURE,
          payer: "ratel",
          ...(organizationId ? { organizationId } : {}),
          ...(backend ? { backend } : {}),
        },
        () =>
          client.messages.create(wellFormedJson({ ...params, model }), {
            maxRetries: 0,
            timeout: TIMEOUT_MS,
            signal,
          }),
        anthropicUsage,
      ),
  };
}

/** The provider answered with an error status, so it gave no message and charges nothing. */
export function notCharged(error: unknown): error is InstanceType<typeof Anthropic.APIError> {
  return error instanceof Anthropic.APIError && error.status !== undefined;
}

/** Another try can pass. */
export function canRetry(error: unknown): boolean {
  return notCharged(error) && (error.status === 429 || Number(error.status) >= 500);
}
