import { getConfig } from "@/config";
import type { RemoteVmProvider } from "@/lib/contracts/remote-vms";
import {
  sandboxDeploymentId,
  sandboxProvider,
} from "@/lib/views/sandboxes/adapters/provider-from-env";

/** The end of the deployment id of the remote VMs. */
export const REMOTE_DEPLOYMENT_SUFFIX = "-remote";

/**
 * The VM service that the core lends to the edition for its remote VMs (ADR-0015): the configured
 * provider, with the deployment id `<deployment id>-remote`. So the core's run sweep, which deletes
 * each VM of its own deployment that it does not know, never deletes a remote VM. Null when no
 * VM service is set up.
 */
export function remoteVmProvider(config = getConfig()): RemoteVmProvider | null {
  const deploymentId = `${sandboxDeploymentId(config)}${REMOTE_DEPLOYMENT_SUFFIX}`;
  return sandboxProvider({ ...config, sandboxes: { ...config.sandboxes, deploymentId } });
}
