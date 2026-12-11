import { AGENT_DIMENSION, GEN_AI, RATEL } from "./constants";

/**
 * The `gen_ai.*` / `ratel.*` keys that carry captured text, and the content-free keys every store
 * keeps: `otel_spans.attributes`, the stored span events, the redacted raw store.
 */

const CONTENT_ATTRIBUTE_KEYS: ReadonlySet<string> = new Set([
  GEN_AI.systemInstructions,
  GEN_AI.inputMessages,
  GEN_AI.outputMessages,
  GEN_AI.toolDefinitions,
  GEN_AI.toolCallArguments,
  GEN_AI.toolCallResult,
  GEN_AI.retrievalQueryText,
  GEN_AI.retrievalDocuments,
  GEN_AI.legacyPrompt,
  GEN_AI.legacyCompletion,
  RATEL.searchQuery,
  // AOBS-7: the question a coding agent asked a person (a `ratel.human.wait` event).
  "ratel.wait.question",
]);
const SAFE_ATTRIBUTE_KEYS: ReadonlySet<string> = new Set([
  "error.type",
  "server.address",
  // AOBS-5: the MCP server of a tool call, a name and no content.
  AGENT_DIMENSION.mcpServer,
]);
const LEGACY_INDEXED_CONTENT_ATTRIBUTE_PATTERN = /^gen_ai\.(?:prompt|completion)\.\d+(?:\.|$)/;

/** A key `otel_spans` keeps: a safe key, or a `gen_ai.*` / `ratel.*` key that carries no content. */
export function isContentFreeAttributeKey(key: string): boolean {
  return (
    SAFE_ATTRIBUTE_KEYS.has(key) ||
    ((key.startsWith("gen_ai.") || key.startsWith("ratel.")) && !isContentAttributeKey(key))
  );
}

/** A `gen_ai.*` / `ratel.*` key that carries captured text: messages, tool payloads, queries. */
export function isContentAttributeKey(key: string): boolean {
  return CONTENT_ATTRIBUTE_KEYS.has(key) || LEGACY_INDEXED_CONTENT_ATTRIBUTE_PATTERN.test(key);
}
