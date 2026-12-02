import { type Config, getConfig } from "@/config";
import type { Quota } from "@/lib/contracts/cloud-remote";
import { getLogger } from "@/lib/platform/logger";
import { readRatelCloudAccount } from "@/lib/platform/ratel-cloud/account";
import {
  type RatelCloudClient,
  RatelCloudError,
  ratelCloudClient,
} from "@/lib/platform/ratel-cloud/client";
import { type ProviderKind, sandboxProviderKind } from "./adapters/provider-from-env";
import { type SandboxProviderChoice, sandboxProviderChoices } from "./provider-choices";

/**
 * The connection of this install to Ratel Cloud (ADR-0015), as the Ratel Cloud section of the
 * organization settings and `get_ratel_cloud_status` show it: connected or not (`GET /account`),
 * the services that are on, the quotas, and what leaves the install for each service. With no key
 * it sends no request. It never gives the key. In the Cloud composition it is only
 * `RatelCloudAbsent`: the page is a 404 there, and the tool names no provider and no choice.
 */
export type RatelCloudStatus = RatelCloudConnection | RatelCloudAbsent;

/** The Cloud composition: Cloud never calls itself, so there is no section. */
export type RatelCloudAbsent = {
  available: false;
  state: "not_configured";
  message: string;
};

export type RatelCloudConnection = {
  available: true;
  /** `not_configured`: no `RATEL_CLOUD_API_KEY`; `refused`: Cloud refused the key. */
  state: "not_configured" | "connected" | "refused" | "unreachable";
  message: string;
  /** The origin of `RATEL_CLOUD_URL`. */
  url: string;
  /** The name of the Ratel Cloud organization of the key, when connected. */
  organization: string | null;
  services: RatelCloudService[];
  quotas: Quota[];
  /** The provider that runs the sandboxes of this install now. */
  sandboxProvider: ProviderKind["kind"];
  /** The ways to run sandboxes, as equal choices. */
  choices: readonly SandboxProviderChoice[];
};

export type RatelCloudService = {
  key: "vms" | "builds" | "simulate";
  title: string;
  /** Null when not connected. */
  on: boolean | null;
  /** What leaves the install when this service is used. */
  disclosure: string;
};

export type RatelCloudStatusDeps = {
  config: Pick<Config, "ratelCloud" | "sandboxes" | "app">;
  nodeEnv: string | undefined;
  /** The client of the configured Ratel Cloud, or null with no key. */
  client: (config: Config["ratelCloud"]) => RatelCloudClient | null;
};

/** One short line per service, from ADR-0015 "What leaves a self-hosted install". */
export const RATEL_CLOUD_DISCLOSURES: Readonly<Record<RatelCloudService["key"], string>> = {
  vms: "The image bundles, files and commands that this install sends to its VMs, the VM labels and its deployment id. Secret values reach a VM as files; Ratel Cloud never logs file contents.",
  builds:
    "The repository at one commit with no file that can hold a secret, up to 20 redacted trace cases with their tool calls, and the prompts and tool definitions of the agent. Only for a project that turned Ratel Cloud on.",
  simulate:
    "The tool definition, the redacted arguments of one call and up to 8 redacted examples.",
};

const TITLES: Readonly<Record<RatelCloudService["key"], string>> = {
  vms: "Sandbox VMs",
  builds: "Sandbox builder",
  simulate: "Tool simulator",
};

const logger = getLogger("sandboxes/ratel-cloud-status");

export async function ratelCloudStatus(
  deps: RatelCloudStatusDeps = {
    config: getConfig(),
    nodeEnv: process.env.NODE_ENV,
    client: ratelCloudClient,
  },
): Promise<RatelCloudStatus> {
  const { config } = deps;
  if (config.app.composition === "cloud") {
    return {
      available: false,
      state: "not_configured",
      message: "This is Ratel Cloud: it does not connect to itself.",
    };
  }
  const base = {
    available: true as const,
    url: new URL(config.ratelCloud.url).origin,
    sandboxProvider: sandboxProviderKind(config, deps.nodeEnv).kind,
    choices: sandboxProviderChoices(config.app.composition),
  };
  const client = deps.client(config.ratelCloud);
  if (!client) {
    return {
      ...base,
      state: "not_configured",
      message:
        "Not connected. Set RATEL_CLOUD_API_KEY on the server to connect. With no key, this install sends no request to Ratel Cloud.",
      organization: null,
      services: servicesOf(null),
      quotas: [],
    };
  }
  // Each load reads the account again; a failure is kept 15 seconds.
  const read = await readRatelCloudAccount(client, { ttlMs: 0 });
  if (read.ok) {
    const { account } = read;
    return {
      ...base,
      state: "connected",
      message: `Connected to the Ratel Cloud organization ${account.organization.name}.`,
      organization: account.organization.name,
      services: servicesOf(account.services),
      quotas: account.quotas,
    };
  }
  const { error } = read;
  logger.warn(
    { error_type: error instanceof Error ? error.name : typeof error },
    "ratel cloud account not read",
  );
  const refused = error instanceof RatelCloudError;
  return {
    ...base,
    state: refused ? "refused" : "unreachable",
    message: refused
      ? `Ratel Cloud refused RATEL_CLOUD_API_KEY (${error.code}). Check the key and its organization in Ratel Cloud.`
      : "Ratel Cloud did not answer. Check RATEL_CLOUD_URL and the network, then load the page again after 15 seconds.",
    organization: null,
    services: servicesOf(null),
    quotas: [],
  };
}

function servicesOf(on: Record<RatelCloudService["key"], boolean> | null): RatelCloudService[] {
  return (["vms", "builds", "simulate"] as const).map((key) => ({
    key,
    title: TITLES[key],
    on: on ? on[key] : null,
    disclosure: RATEL_CLOUD_DISCLOSURES[key],
  }));
}
