import {
  createRemoteSandboxBuilder,
  type RemoteSandboxBuilderDeps,
} from "@/lib/adapters/oss/remote-sandbox-builder";
import { createRemoteSimulatorModel } from "@/lib/adapters/oss/remote-simulator-model";
import type { RatelCloudClient } from "@/lib/contracts/cloud-remote";
import type { SandboxBuilderPort } from "@/lib/contracts/sandbox-builder";
import type { SimulatorModelPort } from "@/lib/contracts/simulator-model";
import { readRatelCloudAccount } from "@/lib/platform/ratel-cloud/account";
import type { NoSimulatorModel } from "../simulators/simulate";
import type { ConsentStore } from "./consent";

/**
 * Ratel Cloud's builder and simulator model for one project of an open-source install
 * (ADR-0015). Each is set only when all of these hold, in this order, and nothing is read or sent
 * before the step that needs it:
 *
 * 1. the composition is open-source and has no builder of its own;
 * 2. `RATEL_CLOUD_API_KEY` is set (no client: no request);
 * 3. the project turned on `Use Ratel Cloud for simulated sandboxes` (off: no request);
 * 4. `GET /account` says that Ratel Cloud builds (`builds`) or simulates (`simulate`) for the key.
 *
 * `state` is what the console offers: `none` (no key: only `Your image`), `consent` (the button
 * `Turn on Ratel Cloud for this project`) or `on`.
 */
export type RatelCloudServices = {
  state: "none" | "consent" | "on";
  builder: SandboxBuilderPort | null;
  simulator: SimulatorModelPort | null;
  /** Why `simulator` is null when `state` is `on`: Cloud does not simulate, refused, or did not answer. */
  simulatorOff: NoSimulatorModel | null;
  /** For a person: what is on, or why a service is not. */
  message: string;
};

export type RatelCloudServicesDeps = {
  composition: "oss" | "cloud";
  /** True when the edition supplies its own builder (`composition.sandboxBuilder`). */
  editionBuilder: boolean;
  /** The client of the configured Ratel Cloud; null with no key. */
  client: RatelCloudClient | null;
  consent: ConsentStore;
  packRepository: RemoteSandboxBuilderDeps["packRepository"];
  wanted: NonNullable<RemoteSandboxBuilderDeps["wanted"]>;
  /** How long an answer of `GET /account` is kept. Default one minute. A failure is kept 15 seconds. */
  accountTtlMs?: number;
};

const SIMULATE_OFF = "Ratel Cloud does not simulate tool calls for this organization now.";

const NONE: RatelCloudServices = {
  state: "none",
  builder: null,
  simulator: null,
  simulatorOff: null,
  message: "Ratel Cloud is not connected: set RATEL_CLOUD_API_KEY on the server.",
};

export async function ratelCloudServices(
  projectId: string,
  deps: RatelCloudServicesDeps,
): Promise<RatelCloudServices> {
  const { client } = deps;
  if (deps.composition !== "oss" || deps.editionBuilder || !client) return NONE;
  if (!(await deps.consent.get(projectId)).on) {
    return {
      state: "consent",
      builder: null,
      simulator: null,
      simulatorOff: null,
      message:
        "Ratel Cloud is connected. Turn it on for this project to build simulated sandboxes.",
    };
  }
  const account = await readRatelCloudAccount(client, { ttlMs: deps.accountTtlMs });
  if (!account.ok) {
    const refused = typeof (account.error as { code?: unknown } | null)?.code === "string";
    const message = failureOf(account.error);
    return {
      state: "on",
      builder: null,
      simulator: null,
      simulatorOff: { reason: refused ? "off" : "unavailable", message },
      message,
    };
  }
  const { builds, simulate } = account.account.services;
  return {
    state: "on",
    builder: builds
      ? createRemoteSandboxBuilder({
          client,
          packRepository: deps.packRepository,
          wanted: deps.wanted,
        })
      : null,
    simulator: simulate ? createRemoteSimulatorModel({ client }) : null,
    simulatorOff: simulate ? null : { reason: "off", message: SIMULATE_OFF },
    message: messageOf(builds, simulate),
  };
}

/**
 * The simulator model of the project for the simulate route: Ratel Cloud's, why Ratel Cloud gives
 * none while the project uses it, or null when the project does not use Ratel Cloud.
 */
export function simulatorModelOf(
  services: RatelCloudServices,
): SimulatorModelPort | NoSimulatorModel | null {
  return services.simulator ?? services.simulatorOff;
}

/** Why `GET /account` gave no answer, for a person. */
function failureOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string"
    ? `Ratel Cloud refused RATEL_CLOUD_API_KEY (${code}).`
    : "Ratel Cloud did not answer. Try again later.";
}

function messageOf(builds: boolean, simulate: boolean): string {
  if (builds && simulate) return "Ratel Cloud builds the simulated sandboxes of this project.";
  const off = [
    builds ? null : "does not build simulated sandboxes",
    simulate ? null : "does not simulate tool calls",
  ].filter(Boolean);
  return `Ratel Cloud ${off.join(" and ")} for this key now.`;
}
