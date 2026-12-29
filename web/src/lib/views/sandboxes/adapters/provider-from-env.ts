import { createHash } from "node:crypto";
import { type Config, getConfig } from "@/config";
import { getLogger } from "@/lib/platform/logger";
import { ratelCloudClient } from "@/lib/platform/ratel-cloud/client";
import type { SandboxProvider } from "../ports/sandbox-provider";
import { createBoatProvider } from "./boat-provider";
import { createLocalDockerProvider } from "./local-docker-provider";
import { createRatelProvider } from "./ratel-provider";

export type SandboxConfig = Pick<Config, "sandboxes" | "app" | "ratelCloud">;

/** The provider that the configuration picks. `refused`: a provider that must not run here. */
export type ProviderKind =
  | { kind: "ratel" }
  | { kind: "boat" }
  | { kind: "local-docker" }
  | { kind: "none" }
  | { kind: "refused"; reason: string };

const providers = new Map<string, SandboxProvider>();
const logger = getLogger("sandboxes/provider-from-env");
let refusalLogged = false;

/** Whether the provider is set up in the configuration. It makes no call. */
export function sandboxProviderConfigured(
  config: SandboxConfig = getConfig(),
  nodeEnv: string | undefined = process.env.NODE_ENV,
): boolean {
  const { kind } = sandboxProviderKind(config, nodeEnv);
  return kind === "ratel" || kind === "boat" || kind === "local-docker";
}

/** The provider, or null when it is not set up or is refused. It makes no call. */
export function sandboxProvider(
  config: SandboxConfig = getConfig(),
  nodeEnv: string | undefined = process.env.NODE_ENV,
): SandboxProvider | null {
  const picked = sandboxProviderKind(config, nodeEnv);
  if (picked.kind === "refused") {
    if (!refusalLogged) logger.error({ reason: picked.reason }, "sandbox provider refused");
    refusalLogged = true;
    return null;
  }
  if (picked.kind === "none") return null;
  const deploymentId = sandboxDeploymentId(config);
  const {
    boatApiKey: apiKey,
    boatApiUrl: baseUrl,
    boatVmType: vmType,
    boatBuildVmType: buildVmType,
  } = config.sandboxes;
  const cloud = config.ratelCloud;
  const key = JSON.stringify([
    picked.kind,
    apiKey,
    baseUrl,
    vmType,
    buildVmType,
    cloud.apiKey,
    cloud.url,
    deploymentId,
  ]);
  const known = providers.get(key);
  if (known) return known;
  const provider = createProvider(picked.kind, config, deploymentId);
  if (!provider) return null;
  providers.set(key, provider);
  return provider;
}

/**
 * The provider of `SANDBOX_PROVIDER`, else boat when `BOAT_API_KEY` is set, else ratel when
 * `RATEL_CLOUD_API_KEY` is set. A provider with no key is none. The local Docker provider gives
 * root on the host daemon and no VM isolation, so it is refused when `NODE_ENV` is `production`,
 * and the Cloud composition accepts it only on a development server (`next dev`, for a local
 * proof of the Cloud edition). The ratel provider is refused in the Cloud composition: Cloud
 * never calls itself.
 */
export function sandboxProviderKind(
  config: SandboxConfig,
  nodeEnv: string | undefined,
): ProviderKind {
  const { provider, boatApiKey } = config.sandboxes;
  const ratelApiKey = config.ratelCloud.apiKey;
  const cloud = config.app.composition === "cloud";
  if (provider === "local-docker") {
    if (nodeEnv === "production") {
      return {
        kind: "refused",
        reason: "SANDBOX_PROVIDER=local-docker does not run in production.",
      };
    }
    if (cloud && nodeEnv !== "development") {
      return {
        kind: "refused",
        reason: "SANDBOX_PROVIDER=local-docker runs in Ratel Cloud only on a development server.",
      };
    }
    return { kind: "local-docker" };
  }
  const picked = provider ?? (boatApiKey ? "boat" : ratelApiKey ? "ratel" : undefined);
  if (picked === "boat") return boatApiKey ? { kind: "boat" } : { kind: "none" };
  if (picked !== "ratel") return { kind: "none" };
  if (cloud) {
    return {
      kind: "refused",
      reason: "The ratel provider does not run in Ratel Cloud: Ratel Cloud never calls itself.",
    };
  }
  return ratelApiKey ? { kind: "ratel" } : { kind: "none" };
}

/**
 * The label value of the VMs of this deployment: `SANDBOX_DEPLOYMENT_ID`, else the first 16 hex
 * characters of the SHA-256 of the public URL, else of the base URL. It does not change while the
 * URL stays the same.
 */
export function sandboxDeploymentId(config: SandboxConfig): string {
  if (config.sandboxes.deploymentId) return config.sandboxes.deploymentId;
  const origin = config.app.publicUrl ?? config.app.baseUrl;
  return createHash("sha256").update(origin).digest("hex").slice(0, 16);
}

function createProvider(
  kind: "ratel" | "boat" | "local-docker",
  config: SandboxConfig,
  deploymentId: string,
): SandboxProvider | null {
  if (kind === "local-docker") return createLocalDockerProvider({ deploymentId });
  if (kind === "ratel") {
    const client = ratelCloudClient(config.ratelCloud);
    return client ? createRatelProvider({ client, deploymentId }) : null;
  }
  const {
    boatApiKey: apiKey,
    boatApiUrl: baseUrl,
    boatVmType: vmType,
    boatBuildVmType: buildVmType,
  } = config.sandboxes;
  return createBoatProvider({ apiKey: apiKey ?? "", baseUrl, vmType, buildVmType, deploymentId });
}
