import type { ContextFile } from "./context";
import type { AgentFacts, CodeAgentPrompt, CodeAgentTool } from "./facts";

/**
 * The facts the static rules read from Vercel AI SDK code (no I/O, no model): the model id of a
 * provider call (`anthropic("claude-sonnet-5-5")`, `openai.chat("gpt-5.1")`), of a `model:` string
 * or of a constant that holds a model id; the `system:` prompt as a string or a constant, else the
 * string constants named as a prompt (`SUPPORT_SYSTEM`); and the
 * tools of a `tools: { … }` object, with the description of each `tool({ … })`. They fill what the
 * model did not say, or stand alone when the deployment has no model or its call failed.
 */

/** The frameworks whose code these rules read. */
export const STATIC_FRAMEWORKS: ReadonlySet<string> = new Set(["vercel-ai", "mastra"]);

const PROVIDERS =
  "anthropic|openai|google|vertex|mistral|xai|groq|bedrock|azure|deepseek|cohere|perplexity|togetherai|fireworks|cerebras|gateway";
const PROVIDER_CALL = new RegExp(`\\b(?:${PROVIDERS})(?:\\.\\w+)?\\(\\s*["'\`]([\\w.:/@-]+)["'\`]`);
const MODEL_PROPERTY = /\bmodel\s*:\s*["'`]([\w.:/@-]+)["'`]/;
/** A string that reads as a model id, assigned to a name: `const MODEL = "claude-sonnet-5-5"`. */
const MODEL_CONSTANT =
  /=\s*["'`]((?:claude|gpt|o[134]|gemini|mistral|magistral|llama|grok|command|deepseek|qwen)[\w.:-]*)["'`]/;
const SYSTEM = /\bsystem\s*:\s*(?:(["'`])((?:\\.|(?!\1)[\s\S])*)\1|([A-Za-z_$][\w$]*))/g;
/** A string constant named as a prompt: `const SUPPORT_SYSTEM = "…"`, `instructions = "…"`. */
const PROMPT_CONSTANT =
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*(?:system|prompt|instruction)[\w$]*)\s*(?::[^=]+)?=\s*(["'`])((?:\\.|(?!\2)[\s\S])*)\2/gi;
const TOOLS_OBJECT = /\btools\s*:\s*\{([^{}]*)\}/g;
const TOOL_DEFINITION =
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*tool\(\s*\{[\s\S]*?\bdescription\s*:\s*(["'`])((?:\\.|(?!\2)[\s\S])*)\2/g;

/** The facts the files show; a field they do not show is null or empty. */
export function staticFacts(files: readonly ContextFile[]): AgentFacts {
  const text = files.map((file) => file.content);
  return {
    name: null,
    model:
      firstMatch(text, PROVIDER_CALL) ??
      firstMatch(text, MODEL_PROPERTY) ??
      firstMatch(text, MODEL_CONSTANT),
    prompts: promptsOf(text),
    tools: toolsOf(text),
  };
}

/** Each field of `facts` that is empty, filled from `fallback`. */
export function withFallback(facts: AgentFacts, fallback: AgentFacts): AgentFacts {
  return {
    name: facts.name ?? fallback.name,
    model: facts.model ?? fallback.model,
    prompts: facts.prompts.length > 0 ? facts.prompts : fallback.prompts,
    tools: facts.tools.length > 0 ? facts.tools : fallback.tools,
  };
}

function promptsOf(texts: readonly string[]): CodeAgentPrompt[] {
  const prompts: CodeAgentPrompt[] = [];
  for (const text of texts) {
    for (const match of text.matchAll(SYSTEM)) {
      const literal = match[2];
      const name = match[3];
      const body = literal ?? (name ? constantOf(texts, name) : null);
      if (body?.trim() && !prompts.some((prompt) => prompt.text === body)) {
        prompts.push({ name: name ?? "system", text: body });
      }
    }
  }
  if (prompts.length > 0) return prompts;
  // The prompt passed as an argument (`system,`): the constants named as one.
  for (const text of texts) {
    for (const match of text.matchAll(PROMPT_CONSTANT)) {
      const body = match[3];
      if (body.trim() && !body.includes("${") && !prompts.some((p) => p.text === body)) {
        prompts.push({ name: match[1], text: body });
      }
    }
  }
  return prompts;
}

function toolsOf(texts: readonly string[]): CodeAgentTool[] {
  const descriptions = new Map<string, string>();
  for (const text of texts) {
    for (const match of text.matchAll(TOOL_DEFINITION)) descriptions.set(match[1], match[3]);
  }
  const tools: CodeAgentTool[] = [];
  for (const text of texts) {
    for (const match of text.matchAll(TOOLS_OBJECT)) {
      for (const entry of match[1].split(",")) {
        const [key, value] = entry.split(":").map((part) => part.trim());
        const name = key?.replace(/^["']|["']$/g, "");
        if (!name || !/^[\w$-]+$/.test(name) || tools.some((tool) => tool.name === name)) continue;
        const description = descriptions.get(value ?? name) ?? descriptions.get(name) ?? null;
        tools.push({ name, description, schema: null, kind: "tool" });
      }
    }
  }
  return tools;
}

/** The string a constant of the files holds: `const SYSTEM = "…"` or a template without `${`. */
function constantOf(texts: readonly string[], name: string): string | null {
  const pattern = new RegExp(
    `\\b(?:const|let|var)\\s+${name}\\s*(?::[^=]+)?=\\s*(["'\`])((?:\\\\.|(?!\\1)[\\s\\S])*)\\1`,
  );
  for (const text of texts) {
    const match = pattern.exec(text);
    if (match && !match[2].includes("${")) return match[2];
  }
  return null;
}

function firstMatch(texts: readonly string[], pattern: RegExp): string | null {
  for (const text of texts) {
    const match = pattern.exec(text);
    if (match) return match[1];
  }
  return null;
}
