import { Resolver } from "node:dns/promises";
import { type HostPermit, hostStates, isIpv4, refusedHosts } from "./domain/hosts";
import type { EgressPolicy } from "./server/server-container";

/**
 * The network of one run. A refused host on the profile stops the run before it starts. The
 * addresses of the refused hosts go to the gateway, which refuses another name for one of them:
 * the VM itself may not resolve a host that it cannot call.
 */
export type EgressDecision =
  | { ok: true; policy: EgressPolicy }
  | { ok: false; refused: string[]; message: string };

/** The IPv4 addresses of a name: none for a name with no record. A lost answer throws. */
export type ResolveHost = (host: string) => Promise<string[]>;

const PARALLEL = 20;

export async function decideEgress(
  asked: readonly string[],
  production: ReadonlySet<string>,
  permits: readonly HostPermit[],
  resolve: ResolveHost,
): Promise<EgressDecision> {
  const refused = hostStates(asked, production, permits)
    .filter(({ state }) => state === "refused")
    .map(({ host }) => host);
  if (refused.length > 0) {
    return {
      ok: false,
      refused,
      message: `The production traces of the server show ${refused.join(", ")}, so Ratel does not open ${refused.length === 1 ? "it" : "them"}. Take ${refused.length === 1 ? "it" : "them"} off the eval profile, or let a person permit each host.`,
    };
  }
  const closed = refusedHosts(production, permits);
  // With no open host there is nothing that a refused host could hide behind.
  if (asked.length === 0) {
    return { ok: true, policy: { allow: [], refused: [], refusedAddresses: [] } };
  }
  const addresses = new Set(closed.filter(isIpv4));
  const names = closed.filter((host) => !isIpv4(host) && !host.includes(":"));
  try {
    await inParallel(names, async (host) => {
      for (const address of await resolve(host)) addresses.add(address);
    });
  } catch {
    const message =
      "Ratel could not read the addresses of the production hosts, so it opens no host. Start the run again.";
    return { ok: false, refused: [], message };
  }
  return {
    ok: true,
    policy: { allow: [...asked], refused: names, refusedAddresses: [...addresses] },
  };
}

/** DNS of this deployment. */
export function systemResolve(): ResolveHost {
  const resolver = new Resolver({ timeout: 3_000, tries: 3 });
  return async (host) => {
    try {
      return await resolver.resolve4(host);
    } catch (error) {
      const code = (error as { code?: string }).code;
      // No answer in time is not "no address": the caller stops. The other codes are an answer: the
      // name has no public address (a name of a private network, for one).
      if (code === "ETIMEOUT" || code === "ECONNREFUSED") throw error;
      return [];
    }
  };
}

async function inParallel<T>(items: readonly T[], work: (item: T) => Promise<void>) {
  const queue = [...items];
  const lane = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
  };
  await Promise.all(Array.from({ length: PARALLEL }, lane));
}
