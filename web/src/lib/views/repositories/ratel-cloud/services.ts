import {
  createRemoteSandboxBuilder,
  type RemoteSandboxBuilderDeps,
} from "@/lib/adapters/oss/remote-sandbox-builder";
import { createRemoteSimulatorModel } from "@/lib/adapters/oss/remote-simulator-model";
import type { AccountResponse, RatelCloudClient } from "@/lib/contracts/cloud-remote";
import type { SandboxBuilderPort } from "@/lib/contracts/sandbox-builder";
import type { SimulatorModelPort } from "@/lib/contracts/simulator-model";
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
  /** How long an answer of `GET /account` is kept. Default one minute. */
  accountTtlMs?: number;
};

const ACCOUNT_TTL_MS = 60_000;

const NONE: RatelCloudServices = {
  state: "none",
  builder: null,
  simulator: null,
  message: "Ratel Cloud is not connected: set RATEL_CLOUD_API_KEY on the server.",
};

/** The answers of `GET /account`, by client: the console and each build read it often. */
const accounts = new WeakMap<RatelCloudClient, { at: number; account: AccountResponse }>();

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
      message:
        "Ratel Cloud is connected. Turn it on for this project to build simulated sandboxes.",
    };
  }
  const account = await accountOf(client, deps.accountTtlMs ?? ACCOUNT_TTL_MS);
  if (!account.ok) {
    return { state: "on", builder: null, simulator: null, message: account.message };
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
    message: messageOf(builds, simulate),
  };
}

async function accountOf(
  client: RatelCloudClient,
  ttlMs: number,
): Promise<{ ok: true; account: AccountResponse } | { ok: false; message: string }> {
  const kept = accounts.get(client);
  if (kept && Date.now() - kept.at < ttlMs) return { ok: true, account: kept.account };
  try {
    const account = await client.call("getAccount");
    accounts.set(client, { at: Date.now(), account });
    return { ok: true, account };
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return {
      ok: false,
      message:
        typeof code === "string"
          ? `Ratel Cloud refused RATEL_CLOUD_API_KEY (${code}).`
          : "Ratel Cloud did not answer. Try again later.",
    };
  }
}

function messageOf(builds: boolean, simulate: boolean): string {
  if (builds && simulate) return "Ratel Cloud builds the simulated sandboxes of this project.";
  const off = [
    builds ? null : "does not build simulated sandboxes",
    simulate ? null : "does not simulate tool calls",
  ].filter(Boolean);
  return `Ratel Cloud ${off.join(" and ")} for this key now.`;
}
