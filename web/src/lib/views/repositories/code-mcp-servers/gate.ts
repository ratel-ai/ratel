import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";

/**
 * Whether Ratel finds the MCP servers in a project's linked repositories and links them to its
 * traces: the `codeMcpServers` switch, off by default. Owner: rstagi. Remove this file and the
 * switch once it is on for every organization.
 */
export function codeMcpServersEnabled(
  projectId: string,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return featureEnabled("codeMcpServers", { projectId }, deps);
}
