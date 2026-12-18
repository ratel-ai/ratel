import { type Config, getConfig } from "@/config";
import { bedrockBackendNamed } from "@/lib/contracts/claude-bedrock";
import {
  type ClaudeBackend,
  DECISION_VENDOR_NAMES,
  type DecisionVendorName,
  type OrganizationProviders,
  type ProviderRoutingPort,
} from "@/lib/contracts/provider-routing";

type RoutingConfig = Pick<Config, "anthropic" | "decisions">;

/**
 * The open-source provider routing (ADR-0032): every organization gets what the deployment's
 * configuration names, read at each ask so a changed setting counts. It is the resolution the
 * core had before the port, and its test holds it to that resolution for each setting:
 *
 * - decisions: the vendor `DECISION_PROVIDER` names, none for a name that is not a vendor, and
 *   OpenAI when it is unset (as `preferredDecisionEngine`);
 * - Claude: Bedrock for `ANTHROPIC_BACKEND=bedrock` (EU) or `bedrock-us` (US), the API when it is unset, and none for any
 *   other value, so a typo cannot send data to the wrong place (as `anthropicClient`).
 */
export function createOssProviderRouting(
  config: () => RoutingConfig = getConfig,
): ProviderRoutingPort {
  return {
    async forOrganization() {
      return configuredProviders(config());
    },
  };
}

export const ossProviderRouting: ProviderRoutingPort = createOssProviderRouting();

/** What the configuration names, the open-source answer for every organization. */
function configuredProviders(config: RoutingConfig): OrganizationProviders {
  return { decisions: configuredDecisionVendor(config), claude: configuredClaude(config) };
}

function configuredDecisionVendor(config: RoutingConfig): OrganizationProviders["decisions"] {
  const named = config.decisions.vendor;
  if (named === undefined) return "openai";
  const lower = named.toLowerCase();
  return (DECISION_VENDOR_NAMES as readonly string[]).includes(lower)
    ? (lower as DecisionVendorName)
    : null;
}

function configuredClaude(config: RoutingConfig): ClaudeBackend | null {
  const { backend } = config.anthropic;
  if (backend === undefined) return "api";
  return bedrockBackendNamed(backend);
}
