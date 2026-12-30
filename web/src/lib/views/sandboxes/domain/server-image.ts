import type { RatelYaml } from "./config";

/**
 * The image of an MCP server of the code, as evals run it (`views/mcp-evals`). It is a version like
 * the version of an agent: the same build, snapshots, VMs, limits and retention. Its sandbox has
 * the name `mcp:<server id>`, which no `ratel.yaml` can have (a colon), so no push can make or
 * replace one. The reads of sandboxes leave these versions out unless they ask for them.
 */
const SERVER_PREFIX = "mcp:";
/** The names of the servers, for `like`. */
export const SERVER_NAMES = `${SERVER_PREFIX}%`;

export function serverSandboxName(serverId: string): string {
  return `${SERVER_PREFIX}${serverId}`;
}

/** Whether a sandbox name is the one of an MCP server. */
export function isServerName(sandboxName: string): boolean {
  return sandboxName.startsWith(SERVER_PREFIX);
}

/**
 * The stage of the Dockerfile that the build of a server takes. It is in the stored configuration of
 * the version only: `ratel.yaml` has no such field, and a push that names one is refused.
 */
export function withBuildTarget(config: RatelYaml, target: string | null): RatelYaml {
  if (target === null || !config.image || "ref" in config.image) return config;
  const image: { dockerfile?: string; context?: string; target?: string } = {
    ...config.image,
    target,
  };
  return { ...config, image };
}

export function buildTargetOf(config: RatelYaml): string | null {
  const { target } = (config.image ?? {}) as { target?: unknown };
  return typeof target === "string" ? target : null;
}

/**
 * The image of the gateway of a server container: Node, by its digest. The build of a server puts
 * it into the snapshot, because a run VM has no way to a registry.
 */
export const GATEWAY_BASE =
  "node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f";
export const GATEWAY_IMAGE = "ratel-gateway:1";
