/**
 * The agent frameworks the detection knows, in the order a file's imports pick one: the agent
 * frameworks first, the raw model SDKs next, Ratel's own `serve()` last. A file that imports
 * LangGraph and LangChain is a LangGraph agent; a file that imports only the Anthropic SDK is an
 * Anthropic SDK agent.
 */

export type Language = "python" | "typescript";

export const LANGUAGES: readonly Language[] = ["python", "typescript"];

export type FrameworkId =
  | "claude-agent-sdk"
  | "openai-agents"
  | "mastra"
  | "langgraph"
  | "crewai"
  | "pydantic-ai"
  | "vercel-ai"
  | "langchain"
  | "anthropic"
  | "ratel-serve";

type FrameworkRule = {
  id: FrameworkId;
  /** A Python source line that imports the framework. */
  python?: RegExp;
  /** A TypeScript or JavaScript module specifier of the framework. */
  typescript?: RegExp;
};

/** Ordered: the first rule that a file's imports match is the file's framework. */
export const FRAMEWORKS: readonly FrameworkRule[] = [
  {
    id: "claude-agent-sdk",
    python: /^\s*(from|import)\s+claude_agent_sdk\b/m,
    typescript: /^@anthropic-ai\/claude-agent-sdk(\/|$)/,
  },
  {
    id: "openai-agents",
    // The package is `openai-agents`, its module is `agents`: a local `agents` module is common,
    // so only an import of the SDK's own names counts.
    python: /^\s*from\s+agents(\.\w+)*\s+import\s+[^\n]*\b(Agent|Runner|function_tool)\b/m,
    typescript: /^@openai\/agents(-[\w-]+)?(\/|$)/,
  },
  { id: "mastra", typescript: /^@mastra\/core(\/|$)/ },
  {
    id: "langgraph",
    python: /^\s*(from|import)\s+langgraph\b/m,
    typescript: /^@langchain\/langgraph(\/|$)/,
  },
  { id: "crewai", python: /^\s*(from|import)\s+crewai\b/m },
  { id: "pydantic-ai", python: /^\s*(from|import)\s+pydantic_ai\b/m },
  { id: "vercel-ai", typescript: /^ai(\/|$)/ },
  {
    id: "langchain",
    python: /^\s*(from|import)\s+langchain(_\w+)?\b/m,
    typescript: /^(langchain|@langchain\/[\w-]+)(\/|$)/,
  },
  {
    id: "anthropic",
    python: /^\s*(from|import)\s+anthropic\b/m,
    typescript: /^@anthropic-ai\/sdk(\/|$)/,
  },
  {
    // Ratel's own entry point of a sandbox image (`serve(run)`): an agent with no model SDK, such
    // as a rule-based one, is still an agent Ratel runs. Last: any framework above names it better.
    id: "ratel-serve",
    python: /^\s*(from\s+ratel_ai\.serve\s+import|import\s+ratel_ai\.serve)\b/m,
    typescript: /^@ratel-ai\/sdk\/serve$/,
  },
];

export const TS_SPECIFIER =
  /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm;

/** The frameworks a source file imports, in {@link FRAMEWORKS} order. */
export function importedFrameworks(language: Language, source: string): FrameworkId[] {
  if (language === "python") {
    return FRAMEWORKS.filter((rule) => rule.python?.test(source)).map((rule) => rule.id);
  }
  const specifiers = [...source.matchAll(TS_SPECIFIER)].map((match) => match[1]);
  return FRAMEWORKS.filter((rule) =>
    specifiers.some((specifier) => rule.typescript?.test(specifier)),
  ).map((rule) => rule.id);
}
