/**
 * Which Ratel agent key is each code agent (no I/O). A pair scores from what both sides show: the
 * name, the tools, the model and the prompt text. The best pairs are taken one to one, and a pair
 * under {@link LINK_THRESHOLD} is no link.
 */

export const LINK_THRESHOLD = 0.6;

export type LinkSource = "name" | "tools" | "model" | "prompt" | "manual";

/** A code agent as the scoring reads it. */
export type CodeAgentProfile = {
  id: string;
  name: string;
  folder: string;
  model: string | null;
  /** The names of its tools and MCP servers. */
  tools: readonly string[];
  prompts: readonly string[];
};

/** An agent key as its spans show it. */
export type AgentKeyProfile = {
  agentKey: string;
  models: readonly string[];
  tools: readonly string[];
  prompts: readonly string[];
};

export type Score = { score: number; source: Exclude<LinkSource, "manual"> };

export type ChosenLink = { codeAgentId: string; agentKey: string } & Score;

/** The weights of the evidence other than the name: full tool overlap alone reaches the threshold. */
const WEIGHTS = { tools: 0.6, model: 0.25, prompt: 0.15 } as const;
/** A name match alone links; the rest of the evidence adds to it up to 1. */
const NAME_SCORE = 0.9;

/** How well a code agent and an agent key match, and the evidence that weighs the most. */
export function scorePair(agent: CodeAgentProfile, key: AgentKeyProfile): Score {
  const evidence = {
    tools: jaccard(agent.tools.map(normalize), key.tools.map(normalize)) * WEIGHTS.tools,
    model: (modelMatches(agent.model, key.models) ? 1 : 0) * WEIGHTS.model,
    prompt: jaccard(words(agent.prompts), words(key.prompts)) * WEIGHTS.prompt,
  };
  const rest = evidence.tools + evidence.model + evidence.prompt;
  if (nameMatches(agent, key.agentKey)) {
    return { score: round(Math.min(1, NAME_SCORE + rest / 10)), source: "name" };
  }
  const [source] = (Object.entries(evidence) as [keyof typeof evidence, number][]).sort(
    (a, b) => b[1] - a[1],
  )[0];
  return { score: round(rest), source };
}

/**
 * The links to store: the best pairs, one agent key per code agent and one code agent per key,
 * each at {@link LINK_THRESHOLD} or more. `taken` holds the keys of manual links: never chosen.
 */
export function chooseLinks(
  agents: readonly CodeAgentProfile[],
  keys: readonly AgentKeyProfile[],
  taken: ReadonlySet<string> = new Set(),
): ChosenLink[] {
  const pairs = agents
    .flatMap((agent) =>
      keys
        .filter((key) => !taken.has(key.agentKey))
        .map((key) => ({
          codeAgentId: agent.id,
          agentKey: key.agentKey,
          ...scorePair(agent, key),
        })),
    )
    .filter((pair) => pair.score >= LINK_THRESHOLD)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.codeAgentId.localeCompare(b.codeAgentId) ||
        a.agentKey.localeCompare(b.agentKey),
    );
  const linkedAgents = new Set<string>();
  const linkedKeys = new Set<string>();
  const chosen: ChosenLink[] = [];
  for (const pair of pairs) {
    if (linkedAgents.has(pair.codeAgentId) || linkedKeys.has(pair.agentKey)) continue;
    linkedAgents.add(pair.codeAgentId);
    linkedKeys.add(pair.agentKey);
    chosen.push(pair);
  }
  return chosen;
}

/** The exact name, or the normalized name or folder: `Support Agent`, `support-agent`, `support`. */
function nameMatches(agent: CodeAgentProfile, agentKey: string): boolean {
  if (agent.name === agentKey) return true;
  const key = stem(agentKey);
  if (!key) return false;
  const folder = agent.folder.slice(agent.folder.lastIndexOf("/") + 1);
  return [agent.name, folder].some((name) => stem(name) === key);
}

function modelMatches(model: string | null, observed: readonly string[]): boolean {
  if (!model) return false;
  const wanted = normalize(model);
  // A provider reports the dated id of an alias: `gpt-5.1` runs as `gpt-5.1-2025-11-13`.
  return observed.some((seen) => {
    const id = normalize(seen.slice(seen.lastIndexOf("/") + 1));
    return id === wanted || id.startsWith(wanted);
  });
}

function jaccard(a: readonly string[], b: readonly string[]): number {
  const left = new Set(a.filter(Boolean));
  const right = new Set(b.filter(Boolean));
  if (left.size === 0 || right.size === 0) return 0;
  let both = 0;
  for (const item of left) if (right.has(item)) both++;
  return both / (left.size + right.size - both);
}

/** The words of 3 letters or more of some texts. */
function words(texts: readonly string[]): string[] {
  return texts.flatMap((text) => text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9.]/g, "");
}

/** The name without case, separators and an `agent` or `bot` suffix. */
function stem(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .replace(/(agent|bot)$/, "");
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}
