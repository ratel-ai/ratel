/**
 * Which third party serves an organization's model calls (ADR-0032). The core asks this port at
 * each call that carries customer content to a decision model or to Claude, with the organization
 * the content belongs to, and calls the provider it names. Absent in the open-source edition, where
 * the core's adapter (`lib/adapters/oss/provider-routing.ts`) answers what the deployment's
 * configuration names, the same for every organization. An edition may answer per organization
 * (Cloud: an `eu` organization on Bedrock EU and an EU decision vendor, a `us` one on the Anthropic
 * API and OpenAI).
 *
 * The answer names a provider only. The keys, the addresses and the models stay the deployment's
 * configuration: a provider named here that the deployment has no key for gives no model, and the
 * feature reports itself as not available, as it does today without a key.
 */

/** The decision vendors the core can call (`lib/readings/decisions/vendors.ts`). */
export const DECISION_VENDOR_NAMES = ["openai", "typesafe", "levanto", "google", "custom"] as const;

export type DecisionVendorName = (typeof DECISION_VENDOR_NAMES)[number];

/** Where a Claude call goes: the Anthropic API, or Amazon Bedrock through EU inference profiles. */
export type ClaudeBackend = "api" | "bedrock";

/**
 * The providers of one organization. `null` means none: the organization gets no model of that
 * kind, and each feature that would ask one reports itself as not available.
 */
export type OrganizationProviders = {
  decisions: DecisionVendorName | null;
  claude: ClaudeBackend | null;
};

export interface ProviderRoutingPort {
  /**
   * The providers of one organization. It answers for any id, also one it does not know (with the
   * deployment's default), and it never throws for an unknown id: a failure is a rejected promise,
   * and the call that asked is not made.
   */
  forOrganization(organizationId: string): Promise<OrganizationProviders>;
}
