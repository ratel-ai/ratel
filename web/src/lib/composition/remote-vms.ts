import { createHash } from "node:crypto";
import { getConfig } from "@/config";
import type { RemoteVmProvider } from "@/lib/contracts/remote-vms";
import {
  type SandboxConfig,
  sandboxDeploymentId,
  sandboxProvider,
} from "@/lib/views/sandboxes/adapters/provider-from-env";

/** The end of the deployment id of the remote VMs. */
export const REMOTE_DEPLOYMENT_SUFFIX = "-remote";

/** The longest deployment id: the longest value of `SANDBOX_DEPLOYMENT_ID` and of a VM label. */
const DEPLOYMENT_ID_MAX = 63;
/** The characters of the hash that keeps two long ids apart once they are cut. */
const HASH_CHARS = 8;

/**
 * The VM service that the core lends to the edition for its remote VMs (ADR-0015): the configured
 * provider, with the deployment id {@link remoteDeploymentId}. So the core's run sweep, which
 * deletes each VM of its own deployment that it does not know, never deletes a remote VM. Null
 * when no VM service is set up.
 */
export function remoteVmProvider(
  config: SandboxConfig = getConfig(),
  make: (config: SandboxConfig) => RemoteVmProvider | null = sandboxProvider,
): RemoteVmProvider | null {
  const deploymentId = remoteDeploymentId(sandboxDeploymentId(config));
  return make({ ...config, sandboxes: { ...config.sandboxes, deploymentId } });
}

/**
 * `<deployment id>-remote`, at most 63 characters. A longer one keeps the start of the id and
 * adds a short hash of the whole id, so two long ids do not get the same remote id.
 */
export function remoteDeploymentId(deploymentId: string): string {
  const plain = `${deploymentId}${REMOTE_DEPLOYMENT_SUFFIX}`;
  if (plain.length <= DEPLOYMENT_ID_MAX) return plain;
  const hash = createHash("sha256").update(deploymentId).digest("hex").slice(0, HASH_CHARS);
  const keep = DEPLOYMENT_ID_MAX - REMOTE_DEPLOYMENT_SUFFIX.length - HASH_CHARS - 1;
  return `${deploymentId.slice(0, keep)}-${hash}${REMOTE_DEPLOYMENT_SUFFIX}`;
}
