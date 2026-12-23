import Anthropic from "@anthropic-ai/sdk";
import { anthropicUsage, trackModelCall } from "@/lib/platform/model-call";
import { providersFor } from "@/lib/platform/provider-routing";
import { claudeFor } from "@/lib/readings/models";
import { wellFormedJson } from "@/lib/readings/text/well-formed";

/** One call of the model of the reference agent. */
export type AgentModel = {
  name: string;
  /** It sends the request one time: the caller holds the cost of one call. */
  create(params: AgentRequest, signal: AbortSignal): Promise<Anthropic.Message>;
};
export type AgentRequest = Omit<Anthropic.MessageCreateParamsNonStreaming, "model">;

const FEATURE = "mcp_eval_agent";
const TIMEOUT_MS = 120_000;

/** The model of the agent for an organization, by its provider routing (ADR-0034). Null: none. */
export async function claudeAgentModel(organizationId: string): Promise<AgentModel | null> {
  const { claude: backendOf } = await providersFor(organizationId);
  const claude = claudeFor(FEATURE, { claude: backendOf });
  if (!claude) return null;
  const { client, model, backend } = claude;
  return {
    name: model,
    create: (params, signal) =>
      trackModelCall(
        // No content: the text of the calls is of a customer, and the trial keeps it.
        {
          provider: "anthropic",
          model,
          feature: FEATURE,
          payer: "ratel",
          organizationId,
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

/** The provider refused the call before it ran, so it is not charged and another try can pass. */
export function notCharged(error: unknown): boolean {
  if (!(error instanceof Anthropic.APIError)) return false;
  return error.status === 429 || (error.status !== undefined && error.status >= 500);
}
