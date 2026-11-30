import { getConfig } from "@/config";
import type { FlagSubject } from "@/lib/contracts/feature-flags";
import { isProjectBound, type McpAuthContext } from "@/lib/mcp/auth";
import { type FlagConfig, featureEnabled } from "@/lib/platform/experimental-features";

/**
 * `mcpApps`: whether the MCP server publishes its `ui://` views and links
 * tools to them (MCP Apps).
 *
 * Owned (ADR-0004): off by default. Without the edition's flags port it is one
 * switch for the deployment, `mcpApps` (or `experimentalFeatures` in
 * the open-source edition), read from the configuration; with it, the edition
 * decides it for the project key or the person (`featureEnabled`), and a failed
 * read is off. The function keeps upstream's name and its caller argument so
 * the route handler stays as upstream's.
 *
 * Off means the server is byte-for-byte what it was without views
 * (`route-handler.apps.test.ts` pins it).
 */
export const MCP_APPS_FLAG = "mcpApps" as const;

export interface McpAppsFlagOptions {
  /**
   * The request is the `initialize` of a client that shows views. Upstream's
   * flag service waits longer there; the configuration has nothing to wait for.
   */
  initialize?: boolean;
}

export async function mcpAppsEnabled(
  auth: McpAuthContext,
  config: FlagConfig = getConfig(),
): Promise<boolean> {
  return featureEnabled(MCP_APPS_FLAG, mcpAppsFlagSubject(auth), { config });
}

/**
 * Who the MCP Apps flag is decided for, as the connection says (decision mcp-apps-scope): a
 * project key for its project and organization; an OAuth connection for the person alone, since
 * one connection serves every project they open. `get_flag_status` reports the flag with it too.
 */
export function mcpAppsFlagSubject(auth: McpAuthContext): FlagSubject {
  if (isProjectBound(auth)) {
    return {
      ...(auth.organization ? { organizationId: auth.organization.id } : {}),
      projectId: auth.projectId,
      actor: `project:${auth.projectId}`,
    };
  }
  return { actor: auth.externalUserId };
}
