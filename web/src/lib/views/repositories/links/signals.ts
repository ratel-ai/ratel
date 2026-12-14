/**
 * The evidence that a code agent and an agent key are the same agent (no I/O). Each signal reads
 * the pair and what the project looks like, and gives a weight with a short text, or nothing. A
 * negative weight is a conflict. The weights add up in `score.ts`; a new signal is one more entry
 * of {@link SIGNALS}.
 */

/** A code agent as the scoring reads it. */
export type CodeAgentProfile = {
  id: string;
  name: string;
  folder: string;
  /** The agent key its code sets as a string (the detection found it there), or `""`/absent. */
  agentKey?: string;
  /** The file that defines it, or that sets its agent key. */
  entryPoint?: string;
  /** The `owner/name` of its repository, when the project still links it. */
  repository: string | null;
  /** The framework the detection found (`claude-agent-sdk`, `openai-agents`…), if any. */
  framework: string | null;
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
  /** The instrumentation scope names of its spans. */
  scopes: readonly string[];
  /** The `gen_ai.provider.name` of its spans (`anthropic`, `openai`…). */
  providers: readonly string[];
  /** The agent keys whose turn its spans sit under: a sub-agent has some. */
  callers: readonly string[];
};

/** How many code agents can be linked, and how many top-level (not sub-agent) keys the traces show. */
export type ProjectShape = { agents: number; rootKeys: number };

export type SignalId =
  | "code-key"
  | "name"
  | "repository"
  | "framework"
  | "provider"
  | "tools"
  | "model"
  | "prompt"
  | "only-agent"
  | "only-key";

export type Reason = { signal: SignalId; weight: number; text: string };

type Signal = {
  id: SignalId;
  weigh(
    agent: CodeAgentProfile,
    key: AgentKeyProfile,
    shape: ProjectShape,
  ): { weight: number; text: string } | null;
};

/** The code sets the key as an exact string: that is where the key comes from, so it links alone. */
const CODE_KEY = 1;
/** A name match alone links. */
const NAME = 0.9;
/** A key named after the repository: every agent of the repository shares it, so it needs more. */
const REPOSITORY = 0.45;
/** Full tool overlap alone links. */
const TOOLS = 0.6;
const MODEL = 0.25;
const PROMPT = 0.15;
const FRAMEWORK = 0.35;
const PROVIDER = 0.1;
/** Only code agent + only top-level key link together, with no other evidence. */
const ONLY = 0.3;

/**
 * The runtimes a key can show, by its name or its spans' instrumentation scope (from the RAT-2202
 * research). One line per framework; the first rule that matches wins. `codex` is no framework the
 * detection finds, but a key of it is surely no other framework's agent.
 */
const KEY_FRAMEWORKS: readonly { id: string; names: RegExp; scopes?: RegExp }[] = [
  {
    id: "claude-agent-sdk",
    names: /^(claude|claudecode|claudeagent|claudeagentsdk)$/,
    scopes: /claude[-_.]?(agent|code)/,
  },
  { id: "codex", names: /^(codex|codexcli|openaicodex)$/, scopes: /codex/ },
  { id: "openai-agents", names: /^openaiagents$/, scopes: /openai[-_.]?agents/ },
  { id: "mastra", names: /^mastra$/, scopes: /^@?mastra\b/ },
  { id: "langgraph", names: /^langgraph$/, scopes: /langgraph/ },
  { id: "crewai", names: /^crewai$/, scopes: /crewai/ },
  { id: "pydantic-ai", names: /^pydanticai$/, scopes: /pydantic[-_.]?ai/ },
  { id: "anthropic", names: /^anthropic$/, scopes: /^(com\.anthropic\.sdk|anthropic$)/ },
  // The Vercel AI SDK's tracer is named `ai`; its gateway and eve send their own.
  { id: "vercel-ai", names: /^vercelai$/, scopes: /^ai$|(^|[^a-z])ai[-_.]?(sdk|gateway)|^eve$/ },
  { id: "langchain", names: /^langchain$/, scopes: /langchain/ },
];

/** The provider each framework calls, when it calls only one. */
const FRAMEWORK_PROVIDER: Readonly<Record<string, string>> = {
  "claude-agent-sdk": "anthropic",
  anthropic: "anthropic",
  "openai-agents": "openai",
};

/** Frameworks close enough that one can show as the other: never a conflict between them. */
const FAMILY: Readonly<Record<string, string>> = {
  "claude-agent-sdk": "anthropic",
  anthropic: "anthropic",
  langgraph: "langchain",
  langchain: "langchain",
  // Mastra runs on the Vercel AI SDK, whose tracer it keeps.
  mastra: "vercel-ai",
  "vercel-ai": "vercel-ai",
};

/** Frameworks that wrap any other: the framework signal says nothing about them. */
const WRAPPERS: ReadonlySet<string> = new Set(["ratel-serve"]);

function familyOf(framework: string): string {
  return FAMILY[framework] ?? framework;
}

/** The framework a key's name or instrumentation scopes show, or null. */
export function frameworkOfKey(key: Pick<AgentKeyProfile, "agentKey" | "scopes">): string | null {
  const name = squash(key.agentKey);
  const scopes = key.scopes.map((scope) => scope.toLowerCase());
  const found = KEY_FRAMEWORKS.find(
    (rule) => rule.names.test(name) || (rule.scopes && scopes.some((s) => rule.scopes?.test(s))),
  );
  return found?.id ?? null;
}

/** Every signal, in the order their reasons are shown. */
export const SIGNALS: readonly Signal[] = [
  {
    id: "code-key",
    weigh: (agent, key) =>
      agent.agentKey && agent.agentKey === key.agentKey
        ? {
            weight: CODE_KEY,
            text: `its code sets the agent key "${key.agentKey}"${agent.entryPoint ? ` in ${agent.entryPoint}` : ""}`,
          }
        : null,
  },
  {
    id: "name",
    weigh: (agent, key) =>
      nameMatches(agent, key.agentKey) ? { weight: NAME, text: "same name" } : null,
  },
  {
    id: "repository",
    weigh(agent, key) {
      const repo = stem(agent.repository?.slice(agent.repository.indexOf("/") + 1) ?? "");
      if (!repo) return null;
      if (stem(key.agentKey) === repo) {
        return { weight: REPOSITORY, text: "named after the repository" };
      }
      return key.scopes.some((scope) => stem(scope) === repo)
        ? { weight: REPOSITORY, text: "its spans' scope is named after the repository" }
        : null;
    },
  },
  {
    id: "framework",
    weigh(agent, key) {
      const seen = frameworkOfKey(key);
      if (!agent.framework || !seen || WRAPPERS.has(agent.framework)) return null;
      if (seen === agent.framework) {
        return { weight: FRAMEWORK, text: `same framework (${seen})` };
      }
      // A close framework (the Anthropic SDK under a `claude` key) is no evidence either way.
      if (familyOf(seen) === familyOf(agent.framework)) return null;
      return {
        weight: -FRAMEWORK,
        text: `${key.agentKey} runs on ${seen}, the code on ${agent.framework}`,
      };
    },
  },
  {
    id: "provider",
    weigh(agent, key) {
      const provider = agent.framework ? FRAMEWORK_PROVIDER[agent.framework] : undefined;
      if (!provider || !key.providers.some((p) => p.toLowerCase().includes(provider))) return null;
      return { weight: PROVIDER, text: `same provider (${provider})` };
    },
  },
  {
    id: "tools",
    weigh(agent, key) {
      const overlap = jaccard(agent.tools.map(normalize), key.tools.map(normalize));
      return overlap > 0
        ? { weight: overlap * TOOLS, text: `${Math.round(overlap * 100)}% the same tools` }
        : null;
    },
  },
  {
    id: "model",
    weigh: (agent, key) =>
      agent.model && modelMatches(agent.model, key.models)
        ? { weight: MODEL, text: `same model (${agent.model})` }
        : null,
  },
  {
    id: "prompt",
    weigh(agent, key) {
      const overlap = jaccard(words(agent.prompts), words(key.prompts));
      return overlap > 0
        ? { weight: overlap * PROMPT, text: `${Math.round(overlap * 100)}% the same prompt words` }
        : null;
    },
  },
  {
    id: "only-agent",
    weigh: (_agent, key, shape) =>
      shape.agents === 1 && isTopLevel(key)
        ? { weight: ONLY, text: "only code agent in the repo" }
        : null,
  },
  {
    id: "only-key",
    weigh: (_agent, key, shape) =>
      shape.rootKeys === 1 && isTopLevel(key)
        ? { weight: ONLY, text: "only top-level agent in the traces" }
        : null,
  },
];

/** A key whose spans sit under no other key's turn. */
export function isTopLevel(key: Pick<AgentKeyProfile, "agentKey" | "callers">): boolean {
  return !key.callers.some((caller) => caller !== key.agentKey);
}

/** The exact name, or the normalized name or folder: `Support Agent`, `support-agent`, `support`. */
function nameMatches(agent: CodeAgentProfile, agentKey: string): boolean {
  if (agent.name === agentKey) return true;
  const key = stem(agentKey);
  if (!key) return false;
  const folder = agent.folder.slice(agent.folder.lastIndexOf("/") + 1);
  return [agent.name, folder].some((name) => stem(name) === key);
}

function modelMatches(model: string, observed: readonly string[]): boolean {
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

function squash(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Words that name no agent: `acme-assistant`, `Acme API` and `acme_prod` all are `acme`. */
const NOISE: ReadonlySet<string> = new Set([
  "agent",
  "agentic",
  "app",
  "service",
  "api",
  "bot",
  "chat",
  "assistant",
  "prod",
]);

/** The name split on case, separators, `.` and `@`, without noise words, joined. */
export function stem(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word && !NOISE.has(word))
    .join("");
}
