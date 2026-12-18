import { composition } from "@/lib/composition/ports";
import type { OrganizationProviders, ProviderRoutingPort } from "@/lib/contracts/provider-routing";
import { getProjectById, type ProjectLookupDb } from "@/lib/platform/projects/queries";

/**
 * Where the core asks which providers serve an organization (ADR-0032). A call site that has the
 * organization, or a project of it, asks here once and hands each field to the model it builds:
 * `decisions` to the decision engine (`resolveDecisionEngine`, `judgeFromConfig`,
 * `decisionClosedQuestions`), `claude` to the Claude client (`anthropicClient`, `models.text`,
 * `claudeFor`, `agentModelConfig`).
 *
 * A field left out means the call's configuration decides. A call with no organization (a
 * platform-level job, or a project whose organization is not found) takes the port's platform
 * answer (`forPlatform`), or the configuration when the port has none; so does every call without
 * an edition's port
 * (`composition.providerRouting`): the open-source adapter (`lib/adapters/oss/provider-routing.ts`)
 * gives every organization what the configuration names, so the configuration of the call is that
 * answer, with no project read. `null` means none. A port that fails rejects, and the call that
 * asked is not made.
 */

/** An organization's providers, or `{}` for the configuration of the call. */
export type ProviderChoice = Partial<OrganizationProviders>;

export interface ProviderRoutingDeps {
  /** The port to ask; the edition's by default. */
  port?: ProviderRoutingPort;
  /** The organization of a project, or null for an unknown project. */
  organizationOf?: (projectId: string) => Promise<string | null>;
  /** Where the default `organizationOf` reads the project; the app database by default. */
  db?: ProjectLookupDb;
}

/**
 * The providers of an organization; without one, the port's platform answer; `{}` (the
 * configuration) without a port or without a platform answer.
 */
export async function providersFor(
  organizationId: string | null | undefined,
  deps: ProviderRoutingDeps = {},
): Promise<ProviderChoice> {
  const port = routingPort(deps);
  if (!port) return {};
  if (organizationId) return port.forOrganization(organizationId);
  return (await port.forPlatform?.()) ?? {};
}

/** The providers of a project's organization; `{}` (the configuration) for an unknown project. */
export async function providersForProject(
  projectId: string,
  deps: ProviderRoutingDeps = {},
): Promise<ProviderChoice> {
  if (!routingPort(deps)) return {};
  const organizationOf = deps.organizationOf ?? ((id: string) => projectOrganization(id, deps.db));
  return providersFor(await organizationOf(projectId), deps);
}

/** The port given, else the edition's; undefined for the open-source answer. */
function routingPort(deps: ProviderRoutingDeps): ProviderRoutingPort | undefined {
  return deps.port ?? composition.providerRouting;
}

async function projectOrganization(
  projectId: string,
  db: ProjectLookupDb | undefined,
): Promise<string | null> {
  return (await getProjectById(projectId, db))?.organizationId ?? null;
}
