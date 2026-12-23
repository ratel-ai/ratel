import type { OrganizationProviders, ProviderRoutingPort } from "./provider-routing";

export type FakeProviderRouting = ProviderRoutingPort & {
  /** Each organization id it was asked about, in order. */
  readonly asked: readonly string[];
};

/**
 * The provider routing in memory, for tests: each organization in `byOrganization` gets its own
 * providers, any other one gets `fallback`.
 */
export function createFakeProviderRouting(
  byOrganization: Readonly<Record<string, OrganizationProviders>> = {},
  fallback: OrganizationProviders = { decisions: "openai", claude: "api" },
): FakeProviderRouting {
  const asked: string[] = [];
  return {
    asked,
    async forOrganization(organizationId) {
      asked.push(organizationId);
      return { ...(byOrganization[organizationId] ?? fallback) };
    },
  };
}
