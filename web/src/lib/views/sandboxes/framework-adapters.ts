/**
 * The adapters of ratel-sdk, one per framework, and the other agents a sandbox can run. The New
 * sandbox dialog links them and the setup prompt (setup-prompt.ts) names them, both from this list.
 *
 * - `eve`: the Ratel channel of eve, with the fakes in ratel.fakes.json.
 * - `ts`: a TypeScript adapter. `ratel init` writes ratel.serve.ts with `serve(createAgent(deps), { fakes })`.
 * - `python`: a Python adapter. `ratel init` writes ratel_entry.py with `serve(create_agent(deps), fakes=[...])`.
 */

/**
 * The eval entry of an adapter (ADR 0021): `serve` of the framework's package over the agent that
 * the factory builds from its dependencies. The setup prompt and the lift recipe both say it.
 */
export const EVAL_ENTRY = {
  ts: "serve(createAgent(deps), { fakes })",
  python: "serve(create_agent(deps), fakes=[...])",
} as const;

/** The fake of a tool the code holds: the tool object itself, so the fake is typed from it. */
export const FAKE_OF_TOOL = "fake(tool, fn)";

/** The fake of a tool the code does not hold (an MCP tool) or of a context function: by name. */
export const FAKE_BY_NAME = 'fake("name", fn)';

/** How the fakes are given, in one sentence for the prompt. */
export const FAKES_RULE = `one \`${FAKE_OF_TOOL}\` per tool, with the tool object itself (the fake is typed from it), and \`${FAKE_BY_NAME}\` only for an MCP tool or a context function`;

/** The adapters of ratel-sdk: one folder per framework. */
export const SANDBOX_ADAPTERS_URL = "https://github.com/ratel-ai/ratel-sdk/tree/main/src/adapters";

export type AdapterKind = "eve" | "ts" | "python";

export interface FrameworkAdapter {
  /** The name of the framework, as the dialog and the prompt show it. Unique. */
  name: string;
  kind: AdapterKind;
  /** The package to install: npm for `eve` and `ts`, PyPI for `python`. */
  package: string;
  /** The module that a Python entry imports `serve` and `fake` from. */
  module?: string;
  /** The README of the adapter. */
  href: string;
}

function adapter(
  name: string,
  kind: AdapterKind,
  folder: string,
  pkg: string,
  module?: string,
): FrameworkAdapter {
  return {
    name,
    kind,
    package: pkg,
    ...(module ? { module } : {}),
    href: `${SANDBOX_ADAPTERS_URL}/${folder}`,
  };
}

/** Every framework with an adapter, in the order the dialog lists them. */
export const FRAMEWORK_ADAPTERS: readonly FrameworkAdapter[] = [
  adapter("eve", "eve", "ts-eve", "@ratel-ai/eve"),
  adapter("Vercel AI SDK", "ts", "ts-vercel-ai-sdk", "@ratel-ai/vercel-ai-sdk"),
  adapter("Mastra", "ts", "ts-mastra", "@ratel-ai/mastra"),
  adapter("OpenAI Agents", "ts", "ts-openai-agents", "@ratel-ai/openai-agents"),
  adapter("LangGraph", "ts", "ts-langgraph", "@ratel-ai/langgraph"),
  adapter("Claude Agent SDK", "ts", "ts-claude-agent-sdk", "@ratel-ai/claude-agent-sdk"),
  adapter(
    "Pydantic AI",
    "python",
    "py-pydantic-ai",
    "ratel-ai-pydantic-ai",
    "ratel_ai_pydantic_ai",
  ),
  adapter(
    "LangGraph (Python)",
    "python",
    "py-langgraph",
    "ratel-ai-langgraph",
    "ratel_ai_langgraph",
  ),
  adapter(
    "OpenAI Agents (Python)",
    "python",
    "py-openai-agents",
    "ratel-ai-openai-agents",
    "ratel_ai_openai_agents",
  ),
  adapter(
    "Claude Agent SDK (Python)",
    "python",
    "py-claude-agent-sdk",
    "ratel-ai-claude-agent-sdk",
    "ratel_claude_agent_sdk",
  ),
];

/** The agents with no adapter: any Node.js agent, and a Python agent in command mode. */
export const OTHER_AGENTS: readonly { name: string; href: string }[] = [
  {
    name: "Node.js",
    href: "https://github.com/ratel-ai/ratel-sdk/tree/main/src/sdk/ts#serve-an-agent-image-ratel-aisdkserve",
  },
  {
    name: "Python",
    href: "https://github.com/ratel-ai/ratel-sdk/tree/main/examples/sandbox-command-agent",
  },
];

/** The adapters of one kind. */
export function adaptersOf(kind: AdapterKind): FrameworkAdapter[] {
  return FRAMEWORK_ADAPTERS.filter((a) => a.kind === kind);
}

/** "A, B or C": the names of the frameworks that `ratel init` reads, adapters first. */
export function frameworkNames(): string {
  const names = [...FRAMEWORK_ADAPTERS, ...OTHER_AGENTS].map((a) => a.name);
  return `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}
