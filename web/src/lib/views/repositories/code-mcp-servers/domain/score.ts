import { basename } from "../../code-agents/domain/paths";
import { list } from "../../links/score";
import { stem } from "../../links/signals";

/**
 * Which server key of the traces is each MCP server of the code (no I/O). A pair adds up three
 * signals: the tools of the traces that the code names (up to {@link TOOLS}), the server's name
 * ({@link NAME}), and its package, folder or repository name ({@link PACKAGE}). The key of a
 * provided server is the `service.name` of its deployment, so the last two compare names that
 * people choose: together they stay under {@link LINK_THRESHOLD}, and no pair links on them. A pair
 * with few matching tools stays under it too: `search` and `fetch` are in many servers.
 *
 * The code can hide tools (a registry, an API's schema), so a traced tool that the code does not
 * name only leaves its share out: it is never a conflict. Pairs are taken best first, one to one.
 * Two pairs as good as each other for the same server or the same key are a tie: neither links.
 */

/** A server of the code, as the scoring reads it. */
export type ServerProfile = {
  id: string;
  name: string | null;
  packageName: string | null;
  folder: string;
  /** `owner/name`. */
  repository: string;
  tools: readonly string[];
  possibleTools: readonly string[];
};

/** A provided server of the traces: its key and the tools it answered. */
export type ServerKeyProfile = { serverKey: string; tools: readonly string[] };

export type ServerSignal = "tools" | "name" | "package";
/** `manual`: a person chose the key, or chose that the server has none. */
export type ServerLinkSource = ServerSignal | "manual";
export type ServerLinkReason = { signal: ServerSignal; weight: number; text: string };
export type ServerCandidate = { serverKey: string; score: number };

export type ServerLink = {
  serverId: string;
  serverKey: string;
  /** 0 to 1. */
  score: number;
  source: ServerSignal;
  reasons: ServerLinkReason[];
};

export type ServerUnlinked = {
  /** `tie`, a key that a better match took, too little evidence, or no key in the traces. */
  kind: "tie" | "taken" | "weak" | "no-keys";
  text: string;
  /** Its best keys, best first (at most 3). */
  candidates: ServerCandidate[];
};

export type ServerLinkChoice = {
  links: ServerLink[];
  unlinked: ({ serverId: string } & ServerUnlinked)[];
};

export const LINK_THRESHOLD = 0.6;
const TIE_MARGIN = 0.05;
const TOOLS = 0.9;
const NAME = 0.4;
const PACKAGE = 0.15;
/** From this many matching tools the share counts in full: `search` and `fetch` are in many servers. */
const FULL_SHARE_TOOLS = 4;
/** Two matching tools need the server's name too, and one is no evidence. */
const FEW_TOOLS = 2;
/** The most a pair with too few tools scores: under {@link LINK_THRESHOLD}. */
const WEAK_SCORE = 0.55;
/** This many matching tools are strong evidence at any share: the code can hide the rest. */
const MANY_TOOLS = 10;
const MANY_TOOLS_STRENGTH = 0.8;

/** A scored pair; `rank` orders the pairs: a higher share of the tools wins at the same score. */
type Pair = ServerLink & { rank: number };

export function chooseServerLinks(
  servers: readonly ServerProfile[],
  allKeys: readonly ServerKeyProfile[],
  taken: ReadonlySet<string> = new Set(),
): ServerLinkChoice {
  const keys = allKeys.filter((key) => !taken.has(key.serverKey));
  const pairs = servers
    .flatMap((server) => keys.map((key) => scorePair(server, key)))
    .sort(
      (a, b) =>
        b.rank - a.rank ||
        a.serverId.localeCompare(b.serverId) ||
        a.serverKey.localeCompare(b.serverKey),
    );
  const label = new Map(servers.map((server) => [server.id, labelOf(server)]));
  const links = new Map<string, Pair>();
  const ties = new Map<string, ServerUnlinked>();
  /** The keys that are decided, with the server that has each; null after a tie. */
  const usedKeys = new Map<string, string | null>();
  const open = (pair: Pair) =>
    !links.has(pair.serverId) && !ties.has(pair.serverId) && !usedKeys.has(pair.serverKey);

  for (const pair of pairs) {
    if (pair.score < LINK_THRESHOLD || !open(pair)) continue;
    const rivals = pairs.filter(
      (other) =>
        other !== pair &&
        open(other) &&
        (other.serverId === pair.serverId || other.serverKey === pair.serverKey) &&
        other.score >= LINK_THRESHOLD - TIE_MARGIN &&
        other.rank >= pair.rank - TIE_MARGIN,
    );
    if (rivals.length === 0) {
      links.set(pair.serverId, pair);
      usedKeys.set(pair.serverKey, pair.serverId);
      continue;
    }
    const tied = [pair, ...rivals];
    const tiedServers = [...new Set(tied.map((one) => one.serverId))].sort();
    const tiedKeys = [...new Set(tied.map((one) => one.serverKey))].sort();
    const who = tiedServers.length > 1 ? list(tiedServers.map((id) => label.get(id) ?? id)) : "It";
    const text = `${who} ${tiedServers.length > 1 ? "match" : "matches"} ${list(tiedKeys)} equally`;
    for (const serverId of tiedServers) {
      ties.set(serverId, { kind: "tie", text, candidates: candidatesOf(pairs, serverId) });
    }
    for (const key of tiedKeys) usedKeys.set(key, null);
  }

  return {
    links: [...links.values()].map(({ rank: _rank, ...link }) => link),
    unlinked: servers.flatMap((server) =>
      links.has(server.id)
        ? []
        : [
            {
              serverId: server.id,
              ...(ties.get(server.id) ??
                whyUnlinked(server.id, pairs, usedKeys, label, keys.length, taken.size)),
            },
          ],
    ),
  };
}

function scorePair(server: ServerProfile, key: ServerKeyProfile): Pair {
  const code = new Set([...server.tools, ...server.possibleTools]);
  const traced = [...new Set(key.tools)];
  const matched = traced.filter((tool) => code.has(tool)).length;
  const share = traced.length > 0 ? matched / traced.length : 0;
  const strength = Math.max(
    share * Math.min(1, matched / FULL_SHARE_TOOLS),
    MANY_TOOLS_STRENGTH * Math.min(1, matched / MANY_TOOLS),
  );
  const reasons: ServerLinkReason[] = [];
  if (matched > 0) {
    reasons.push({
      signal: "tools",
      weight: round(strength * TOOLS),
      text: `its code names ${matched} of the ${traced.length} ${traced.length === 1 ? "tool" : "tools"} in the traces`,
    });
  }
  const named = server.name !== null && sameName(server.name, key.serverKey);
  if (named) {
    reasons.push({ signal: "name", weight: NAME, text: `same name (${server.name})` });
  }
  const place = namedAfter(server, key.serverKey);
  if (place) {
    reasons.push({ signal: "package", weight: PACKAGE, text: `${key.serverKey} is ${place}` });
  }
  const sum = reasons.reduce((total, reason) => total + reason.weight, 0);
  const enough = matched > FEW_TOOLS || (matched === FEW_TOOLS && named);
  const total = enough ? sum : Math.min(sum, WEAK_SCORE);
  const strongest = reasons.reduce<ServerLinkReason | null>(
    (best, reason) => (reason.weight > (best?.weight ?? 0) ? reason : best),
    null,
  );
  return {
    serverId: server.id,
    serverKey: key.serverKey,
    score: round(Math.min(1, total)),
    source: strongest?.signal ?? "name",
    reasons,
    rank: total + share,
  };
}

/** The package, folder or repository that a key is named after, in words. */
function namedAfter(server: ServerProfile, serverKey: string): string | null {
  const repository = server.repository.slice(server.repository.indexOf("/") + 1);
  const places = [
    ["package", server.packageName],
    ["folder", server.folder ? basename(server.folder) : null],
    ["repository", repository],
  ] as const;
  const found = places.find(([, name]) => name && sameName(name, serverKey));
  return found ? `named after its ${found[0]} (${found[1]})` : null;
}

function sameName(name: string, serverKey: string): boolean {
  const key = serverStem(serverKey);
  return key !== "" && serverStem(name) === key;
}

/** The name without its separators and the words that name no server: `Acme MCP Server` is `acme`. */
function serverStem(name: string): string {
  return stem(
    name
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[^A-Za-z0-9]+/g, " ")
      .replace(/\b(mcp|servers?)\b/gi, " "),
  );
}

function whyUnlinked(
  serverId: string,
  pairs: readonly Pair[],
  usedKeys: ReadonlyMap<string, string | null>,
  label: ReadonlyMap<string, string>,
  keyCount: number,
  takenCount: number,
): ServerUnlinked {
  const candidates = candidatesOf(pairs, serverId);
  if (keyCount === 0) {
    const text =
      takenCount > 0
        ? "Every MCP server of the traces is linked by hand to another server"
        : "No MCP server in the traces of the last 7 days";
    return { kind: "no-keys", text, candidates };
  }
  const best = pairs.find((pair) => pair.serverId === serverId && pair.score > 0);
  if (!best) {
    const byHand =
      takenCount > 0 ? `; ${takenCount} ${takenCount === 1 ? "is" : "are"} linked by hand` : "";
    return { kind: "weak", text: `No MCP server of the traces matches it${byHand}`, candidates };
  }
  if (best.score >= LINK_THRESHOLD) {
    const owner = usedKeys.get(best.serverKey);
    const text = owner
      ? `Its best match, ${best.serverKey}, matches ${label.get(owner) ?? owner} better`
      : `Its best match, ${best.serverKey}, matches other servers better`;
    return { kind: "taken", text, candidates };
  }
  return {
    kind: "weak",
    text: `Its best match, ${best.serverKey}, is ${percent(best.score)} sure (${list(
      best.reasons.map((reason) => reason.text),
    )}); a link needs ${percent(LINK_THRESHOLD)}`,
    candidates,
  };
}

function candidatesOf(pairs: readonly Pair[], serverId: string): ServerCandidate[] {
  return pairs
    .filter((pair) => pair.serverId === serverId && pair.score > 0)
    .slice(0, 3)
    .map((pair) => ({ serverKey: pair.serverKey, score: pair.score }));
}

/** What a server is called: its name in the code, else its package, folder or repository. */
export function labelOf(
  server: Pick<ServerProfile, "name" | "packageName" | "folder"> & { repository: string | null },
): string {
  return (
    server.name ??
    server.packageName ??
    (basename(server.folder || server.repository || "") || "MCP server")
  );
}

function percent(score: number): string {
  return `${Math.round(score * 100)}%`;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
