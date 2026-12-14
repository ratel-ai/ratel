import {
  type AgentKeyProfile,
  type CodeAgentProfile,
  isTopLevel,
  type ProjectShape,
  type Reason,
  SIGNALS,
  type SignalId,
} from "./signals";

/**
 * Which Ratel agent key is each code agent (no I/O). A pair scores the sum of the weights of the
 * signals of `signals.ts` (code key, name, framework, provider, tools, model, prompt, only code agent, only
 * top-level key), at most 1. A pair whose code sets the key ranks above every other. The best
 * pairs are taken one to one, and a pair under
 * {@link LINK_THRESHOLD} is no link. Two pairs within {@link TIE_MARGIN} of each other for the
 * same agent or the same key are a tie: neither is linked. Each code agent left unlinked gets why.
 */

export { frameworkOfKey } from "./signals";
export type { AgentKeyProfile, CodeAgentProfile, ProjectShape, Reason, SignalId };

export const LINK_THRESHOLD = 0.6;
export const TIE_MARGIN = 0.05;

export type LinkSource = SignalId | "manual";

export type Score = { score: number; source: SignalId; reasons: Reason[] };

export type ChosenLink = {
  codeAgentId: string;
  agentKey: string;
  /** The keys whose spans sit under its turn (through `caller_agent_key`): they follow its link. */
  subAgents: string[];
} & Score;

export type Candidate = { agentKey: string; score: number };

/** Why a code agent has no link: a real conflict, or too little evidence. */
export type UnlinkedKind = "tie" | "taken" | "conflict" | "weak" | "no-keys";

export type Unlinked = {
  codeAgentId: string;
  kind: UnlinkedKind;
  text: string;
  /** Its best keys, best first (at most 3). */
  candidates: Candidate[];
};

export type LinkChoice = { links: ChosenLink[]; unlinked: Unlinked[] };

/** How well a code agent and an agent key match, why, and the evidence that weighs the most. */
export function scorePair(
  agent: CodeAgentProfile,
  key: AgentKeyProfile,
  shape: ProjectShape,
): Score {
  const reasons = SIGNALS.flatMap((signal) => {
    const found = signal.weigh(agent, key, shape);
    return found && found.weight !== 0
      ? [{ signal: signal.id, weight: round(found.weight), text: found.text }]
      : [];
  });
  const total = reasons.reduce((sum, reason) => sum + reason.weight, 0);
  const strongest = reasons.reduce<Reason | null>(
    (best, reason) => (reason.weight > (best?.weight ?? 0) ? reason : best),
    null,
  );
  return {
    score: round(Math.max(0, Math.min(1, total))),
    source: strongest?.signal ?? "name",
    reasons,
  };
}

/**
 * The links to store and why the other code agents have none: the best pairs, one agent key per
 * code agent and one code agent per key, each at {@link LINK_THRESHOLD} or more. `taken` holds the
 * keys of manual links: never chosen. `linkedByHand` counts the code agents with a manual link,
 * left out of `agents`: the project still has them, so the others are not its only agent.
 */
export function chooseLinks(
  agents: readonly CodeAgentProfile[],
  allKeys: readonly AgentKeyProfile[],
  taken: ReadonlySet<string> = new Set(),
  linkedByHand = 0,
): LinkChoice {
  const keys = allKeys.filter((key) => !taken.has(key.agentKey));
  const shape: ProjectShape = {
    agents: agents.length + linkedByHand,
    rootKeys: allKeys.filter(isTopLevel).length,
  };
  const pairs = agents
    .flatMap((agent) =>
      keys.map((key) => ({
        codeAgentId: agent.id,
        agentKey: key.agentKey,
        subAgents: [] as string[],
        ...scorePair(agent, key, shape),
      })),
    )
    .sort(
      (a, b) =>
        rankOf(b) - rankOf(a) ||
        a.codeAgentId.localeCompare(b.codeAgentId) ||
        a.agentKey.localeCompare(b.agentKey),
    );
  const strong = pairs.filter((pair) => pair.score >= LINK_THRESHOLD);
  const doneAgents = new Map<string, ChosenLink | Unlinked>();
  const usedKeys = new Map<string, string>();
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));

  for (const pair of strong) {
    if (doneAgents.has(pair.codeAgentId) || usedKeys.has(pair.agentKey)) continue;
    const near = (other: ChosenLink) =>
      other !== pair && rankOf(other) >= rankOf(pair) - TIE_MARGIN && !usedKeys.has(other.agentKey);
    const otherKeys = strong.filter(
      (other) => near(other) && other.codeAgentId === pair.codeAgentId,
    );
    const otherAgents = strong.filter(
      (other) =>
        near(other) && other.agentKey === pair.agentKey && !doneAgents.has(other.codeAgentId),
    );
    if (otherAgents.length > 0) {
      const tied = [pair, ...otherAgents];
      const who = list(tied.map((p) => names.get(p.codeAgentId) ?? p.codeAgentId));
      for (const p of tied) {
        doneAgents.set(p.codeAgentId, {
          codeAgentId: p.codeAgentId,
          kind: "tie",
          text: `${who} match ${pair.agentKey} equally (${percent(pair.score)})`,
          candidates: candidatesOf(pairs, p.codeAgentId),
        });
      }
      usedKeys.set(pair.agentKey, "");
      continue;
    }
    if (otherKeys.length > 0) {
      const tiedKeys = list([pair.agentKey, ...otherKeys.map((p) => p.agentKey)]);
      doneAgents.set(pair.codeAgentId, {
        codeAgentId: pair.codeAgentId,
        kind: "tie",
        text: `${tiedKeys} match it equally (${percent(pair.score)})`,
        candidates: candidatesOf(pairs, pair.codeAgentId),
      });
      continue;
    }
    doneAgents.set(pair.codeAgentId, pair);
    usedKeys.set(pair.agentKey, pair.codeAgentId);
  }

  const roots = rootsOf(keys);
  const links = [...doneAgents.values()]
    .filter((d): d is ChosenLink => "agentKey" in d)
    .map((link) => ({
      ...link,
      subAgents: keys
        .map((key) => key.agentKey)
        .filter((k) => k !== link.agentKey && roots.get(k) === link.agentKey && !usedKeys.get(k))
        .sort(),
    }));
  const unlinked = agents.map((agent) => {
    const done = doneAgents.get(agent.id);
    if (done && "kind" in done) return done;
    if (done) return null;
    return whyUnlinked(agent.id, pairs, keys.length, taken.size, usedKeys, names);
  });
  return { links, unlinked: unlinked.filter((u): u is Unlinked => u !== null) };
}

/**
 * The order of the pairs: the score, and a pair whose code sets the key above every pair whose
 * does not. Other signals can reach the cap of 1 too (a name and a framework); the key the code
 * sets is the one that says where it comes from, so they never tie with it.
 */
function rankOf(pair: Score): number {
  return pair.score + (pair.reasons.some((reason) => reason.signal === "code-key") ? 1 : 0);
}

function whyUnlinked(
  codeAgentId: string,
  pairs: readonly ChosenLink[],
  keyCount: number,
  takenCount: number,
  usedKeys: ReadonlyMap<string, string>,
  names: ReadonlyMap<string, string>,
): Unlinked {
  const candidates = candidatesOf(pairs, codeAgentId);
  if (keyCount === 0) {
    return {
      codeAgentId,
      kind: "no-keys",
      text:
        takenCount > 0
          ? "Every agent key of the last 7 days is linked by hand to another agent"
          : "No agent key in the traces of the last 7 days",
      candidates,
    };
  }
  const best = pairs.find((pair) => pair.codeAgentId === codeAgentId);
  const owner = best ? usedKeys.get(best.agentKey) : undefined;
  if (best && best.score >= LINK_THRESHOLD && owner) {
    return {
      codeAgentId,
      kind: "taken",
      text: `Its best match, ${best.agentKey}, matches ${names.get(owner) ?? owner} better`,
      candidates,
    };
  }
  const conflict = best?.reasons.find((reason) => reason.weight < 0);
  if (best && conflict) {
    return {
      codeAgentId,
      kind: "conflict",
      text: `Its best match, ${best.agentKey}, conflicts: ${conflict.text}`,
      candidates,
    };
  }
  return {
    codeAgentId,
    kind: "weak",
    text:
      best && best.score > 0
        ? `Its best match, ${best.agentKey}, is ${percent(best.score)} sure (${list(
            best.reasons.map((reason) => reason.text),
          )}); a link needs ${percent(LINK_THRESHOLD)}`
        : "No agent key of the traces matches it",
    candidates,
  };
}

/** The top-level key each key's turn sits under (itself for a top-level key). */
function rootsOf(keys: readonly AgentKeyProfile[]): Map<string, string> {
  const byKey = new Map(keys.map((key) => [key.agentKey, key]));
  const roots = new Map<string, string>();
  for (const key of keys) {
    let at = key;
    const seen = new Set([at.agentKey]);
    for (;;) {
      const caller = at.callers.find((c) => c !== at.agentKey && byKey.has(c) && !seen.has(c));
      const next = caller ? byKey.get(caller) : undefined;
      if (!next) break;
      seen.add(next.agentKey);
      at = next;
    }
    roots.set(key.agentKey, at.agentKey);
  }
  return roots;
}

function candidatesOf(pairs: readonly ChosenLink[], codeAgentId: string): Candidate[] {
  return pairs
    .filter((pair) => pair.codeAgentId === codeAgentId && pair.score > 0)
    .slice(0, 3)
    .map((pair) => ({ agentKey: pair.agentKey, score: pair.score }));
}

/** `a`, `a and b`, `a, b and c`. */
export function list(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function percent(score: number): string {
  return `${Math.round(score * 100)}%`;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
