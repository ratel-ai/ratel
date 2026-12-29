import { Resolver } from "node:dns/promises";
import { type HostPermit, type HostView, hostStates, isIpv4, refusedHosts } from "./domain/hosts";
import type { EgressPolicy } from "./server/server-container";

/**
 * The network of one run. A refused host on the profile stops the run before it starts, and so does
 * a host whose aliases (CNAME) name a refused one. The addresses of the refused hosts go to the
 * gateway, which refuses another name for one of them: the VM itself may not resolve a host that it
 * cannot call.
 */
export type EgressDecision =
  | { ok: true; policy: EgressPolicy }
  | {
      ok: false;
      refused: string[];
      message: string;
      /** What a person does about it. Absent: a new run can work. */
      personStep?: string;
    };

/** DNS, one record type at a time: none for a name with no record. A lost answer throws. */
export type HostDns = {
  /** The IPv4 addresses. */
  addresses(host: string): Promise<string[]>;
  /** The next name of an alias (CNAME). */
  aliases(host: string): Promise<string[]>;
};

type Stopped = Extract<EgressDecision, { ok: false }>;

const PARALLEL = 20;
/** The gateway follows as many (`gateway-program.ts`). */
const MAX_ALIASES = 10;

export async function decideEgress(
  asked: readonly string[],
  production: ReadonlySet<string>,
  permits: readonly HostPermit[],
  dns: HostDns,
): Promise<EgressDecision> {
  const refused = hostStates(asked, production, permits)
    .filter(({ state }) => state === "refused")
    .map(({ host }) => host);
  if (refused.length > 0) {
    const one = refused.length === 1;
    return stopped(
      `The production traces of the server show ${refused.join(", ")}, so Ratel does not open ${one ? "it" : "them"}. Take ${one ? "it" : "them"} off the eval profile, or let a person permit each host.`,
      `A person ${takesOff(refused)}, or permits ${one ? "it" : "each one"}, ${IN_NETWORK}`,
      refused,
    );
  }
  const closed = refusedHosts(production, permits);
  // With no open host there is nothing that a refused host could hide behind.
  if (asked.length === 0) {
    return { ok: true, policy: { allow: [], refused: [], refusedAddresses: [] } };
  }
  const addresses = new Set(closed.filter(isIpv4));
  const names = closedNames(production, permits);
  const chains = new Map<string, AliasChain>();
  const questions = [
    // With no closed host, an alias has nothing to name.
    ...(names.length > 0 ? asked : []).map((host) => async () => {
      chains.set(host, await aliasChain(host, dns));
    }),
    ...names.map((host) => async () => {
      for (const address of await dns.addresses(host)) addresses.add(address);
    }),
  ];
  try {
    await inParallel(questions, (ask) => ask());
  } catch (error) {
    if (error instanceof AliasesNotRead) {
      return stopped(
        `Ratel could not read the aliases of ${error.host}, so it opens no host. Start the run again. If it stops again, take ${error.host} off the eval profile.`,
        `If the next run stops too, a person ${takesOff([error.host])}, ${IN_NETWORK}`,
      );
    }
    return stopped(
      "Ratel could not read the addresses of the production hosts, so it opens no host. Start the run again.",
    );
  }
  const problem = aliasProblem(asked, chains, new Set(names));
  if (problem) return problem;
  return {
    ok: true,
    policy: { allow: [...asked], refused: names, refusedAddresses: [...addresses] },
  };
}

/** The production names that nobody permitted: an alias can name one of them, and no IP address. */
export function closedNames(
  production: ReadonlySet<string>,
  permits: readonly HostPermit[],
): string[] {
  return refusedHosts(production, permits).filter((host) => !isIpv4(host) && !host.includes(":"));
}

/**
 * What a run would say about the aliases of each of these hosts, for a view. A host with no answer
 * in the time limit is not in the result. After the limit there is no new question.
 */
export async function readAliases(
  hosts: readonly string[],
  closed: readonly string[],
  dns: HostDns,
  limitMs: number,
): Promise<Map<string, Pick<HostView, "state" | "message">>> {
  const read = new Map<string, Pick<HostView, "state" | "message">>();
  if (hosts.length === 0) return read;
  let late = false;
  const inTime: HostDns = {
    ...dns,
    aliases: (name) => (late ? Promise.reject(new Error("late")) : dns.aliases(name)),
  };
  const all = inParallel(hosts, async (host) => {
    const chain = await aliasChain(host, inTime).catch(() => null);
    if (late || !chain) return;
    const problem = aliasProblem([host], new Map([[host, chain]]), new Set(closed));
    const state = problem === null ? "open" : problem.refused.length > 0 ? "alias" : "unclear";
    read.set(host, { state, message: problem?.message ?? null });
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, limitMs);
  });
  await Promise.race([all, limit]);
  clearTimeout(timer);
  late = true;
  return read;
}

/** DNS of this deployment. */
export function systemDns(): HostDns {
  const resolver = new Resolver({ timeout: 3_000, tries: 3 });
  const answerOf = async (asked: Promise<string[]>) => {
    try {
      return await asked;
    } catch (error) {
      const code = (error as { code?: string }).code;
      // Only these are an answer: the name has no record. After any other failure the caller stops.
      if (code === "ENODATA" || code === "ENOTFOUND" || code === "EBADNAME") return [];
      throw error;
    }
  };
  return {
    addresses: (host) => answerOf(resolver.resolve4(host)),
    aliases: (host) => answerOf(resolver.resolveCname(host)),
  };
}

/** The names that a host is an alias of, in order. Not `whole`: a circle, or too many of them. */
type AliasChain = { names: string[]; whole: boolean };

class AliasesNotRead extends Error {
  constructor(readonly host: string) {
    super("the aliases of a host were not read");
    this.name = "AliasesNotRead";
  }
}

async function aliasChain(host: string, dns: HostDns): Promise<AliasChain> {
  const names: string[] = [];
  for (let name = host; ; ) {
    const [next] = await dns.aliases(name).catch(() => {
      throw new AliasesNotRead(host);
    });
    if (next === undefined) return { names, whole: true };
    name = next.toLowerCase().replace(/\.$/, "");
    if (names.length === MAX_ALIASES || name === host || names.includes(name)) {
      return { names, whole: false };
    }
    names.push(name);
  }
}

/** Why the aliases of the asked hosts stop the run, or null. */
function aliasProblem(
  asked: readonly string[],
  chains: ReadonlyMap<string, AliasChain>,
  closed: ReadonlySet<string>,
): Stopped | null {
  const found = asked.flatMap((host) => {
    const production = (chains.get(host)?.names ?? []).filter((name) => closed.has(name));
    return production.length > 0 ? [{ host, production }] : [];
  });
  if (found.length > 0) {
    const refused = [...new Set(found.flatMap(({ production }) => production))];
    const pairs = found.map(
      ({ host, production }) => `${host} is an alias of ${production.join(" and ")}`,
    );
    const one = refused.length === 1;
    return stopped(
      `${pairs.join(", ")}. The production traces of the server show ${refused.join(", ")}, so Ratel does not open ${one ? "it" : "them"}. Take ${found.map(({ host }) => host).join(", ")} off the eval profile. Or add ${refused.join(", ")} to its hosts, and let a person permit ${one ? "it" : "each one"}.`,
      `A person ${takesOff(found.map(({ host }) => host))}, or adds ${refused.join(", ")} to them and permits ${one ? "it" : "each one"}, ${IN_NETWORK}`,
      refused,
    );
  }
  const endless = asked.find((host) => chains.get(host)?.whole === false);
  if (endless === undefined) return null;
  return stopped(
    `Ratel could not follow the aliases of ${endless}: they are more than ${MAX_ALIASES}, or they go in a circle. Take ${endless} off the eval profile.`,
    `A person ${takesOff([endless])}, ${IN_NETWORK}`,
  );
}

const IN_NETWORK = "in the Network section of the page of the server.";

function takesOff(hosts: readonly string[]): string {
  return `takes ${hosts.join(", ")} off the hosts of the eval profile`;
}

function stopped(message: string, personStep?: string, refused: string[] = []): Stopped {
  return { ok: false, refused, message, ...(personStep ? { personStep } : {}) };
}

async function inParallel<T>(items: readonly T[], work: (item: T) => Promise<void>) {
  const queue = [...items];
  const lane = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
  };
  await Promise.all(Array.from({ length: PARALLEL }, lane));
}
