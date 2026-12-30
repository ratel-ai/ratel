import { RATEL_PROMPT } from "@/lib/ingest/otlp/constants";
import { isContentAttributeKey, isContentFreeAttributeKey } from "@/lib/ingest/otlp/content-keys";
import { ARGUMENT_KEYS, RESULT_KEYS } from "@/lib/ingest/otlp/derive-tools";
import { isContentNamedKey, isCustomAttributeKey } from "@/lib/ingest/properties/keys";
import { standardPropertyOf } from "@/lib/ingest/properties/standard";

/**
 * Which attribute keys and trace properties hold captured text: prompts, messages, tool arguments
 * and results. Three kinds of key, three rules:
 *
 * - `gen_ai.*` and `ratel.*`: the content keys of ingest, and a name that says content.
 * - The namespace of another instrumentation (`ai.*`, `llm.*`, `lk.*`): refused unless its name ends
 *   in a measure or an identity. A new version can add a content key that nobody listed here.
 * - The project's own keys: they read, but for a name of content (`isContentNamedKey`) and the keys
 *   that a convention writes with no namespace (`tool_arguments`).
 */

/**
 * The content keys that each instrumentation writes with no namespace of its own. A new one goes in
 * the block of its writer, from the docs of the writer.
 */
const KEYS_BY_WRITER = {
  "tool calls that ingest reads": [...ARGUMENT_KEYS, ...RESULT_KEYS],
  // code.claude.com/docs/en/monitoring-usage: the spans, with detailed tracing too.
  "Claude Code and the Claude Agent SDK": [
    "bash_command",
    "file_path",
    "full_command",
    "new_context",
    "response.model_output",
    "system_prompt_preview",
    "system_reminders",
    "tool_input",
    "user_prompt",
    "user_system_prompt",
  ],
  "Pydantic AI": ["all_messages_events", "events", "final_result", "model_request_parameters"],
  "Logfire for model clients": ["request_data", "response_data"],
  OpenInference: ["crew_inputs", "evaluation.explanation", "flow_inputs", "tool.parameters"],
  "Strands Agents": ["system_prompt"],
  "MLflow and LangSmith": ["inputs", "outputs"],
} as const;
const CONTENT_KEYS: ReadonlySet<string> = new Set(Object.values(KEYS_BY_WRITER).flat());
/** Instrumentation namespaces that `isCustomAttributeKey` takes for the project's own. */
const MORE_NAMESPACES = [
  "adk.",
  "braintrust.",
  "crewai.",
  "embedding.",
  "haystack.",
  "lk.",
  "mlflow.",
  "pydantic_ai.",
  "reranker.",
  "retrieval.",
] as const;
/** Keys of an instrumentation that hold what the project set, as `ai.telemetry.metadata.*` does. */
const METADATA_PREFIXES = [
  "braintrust.metadata.",
  "langfuse.observation.metadata.",
  "langfuse.trace.metadata.",
] as const;
/** Counts and costs whose last segment can be `prompt` or `completion`. */
const MEASURE_PREFIXES = [
  "gen_ai.usage.",
  "ai.usage.",
  "llm.cost.",
  "llm.token_count.",
  "llm.usage.",
] as const;
/** Names and times that the rules below would refuse. */
const PLAIN_KEYS: ReadonlySet<string> = new Set([
  "ai.response.avgOutputTokensPerSecond",
  "ai.response.msToFinish",
  "ai.response.msToFirstChunk",
  "gen_ai.prompt.name",
  "gen_ai.prompt.version",
  ...Object.values(RATEL_PROMPT),
]);
const CONTENT_WORD =
  /^(prompts?|completions?|messages?|contents?|text|body|inputs?|outputs?|query|queries|instructions?|arguments?|args|parameters|results?|documents?|choices?|questions?|answers?|transcripts?|explanation)$/;
/** A last word that names a measure or an identity, as in `input_tokens` or `llm.model_name`. */
const PLAIN_WORD =
  /^(tokens?|counts?|total|size|length|chars|bytes|ms|duration|delay|time|ttft|ttfb|cost|usd|ids?|name|version|model|provider|system|type|kind|role|format|status|code|hash|reasons?|level|language|environment|release|temperature|limit|probability|streaming)$/;

/** Whether the value of an attribute key, or of a trace property of this name, can be captured text. */
export function holdsCapturedText(key: string): boolean {
  if (PLAIN_KEYS.has(key) || MEASURE_PREFIXES.some((prefix) => key.startsWith(prefix)))
    return false;
  if (isContentNamedKey(key) || underContentKey(key)) return true;
  const segments = key.split(".").map(words);
  const last = segments.at(-1) ?? [];
  const plain = PLAIN_WORD.test(last.at(-1) ?? "");
  if (isContentFreeAttributeKey(key)) return !plain && namesContent(last);
  if (isOwnKey(key)) return false;
  return !plain || segments.slice(0, -1).some(namesContent);
}

/** A content key, or a key under one: `gen_ai.input.messages.0.parts`. */
function underContentKey(key: string): boolean {
  const parts = key.split(".");
  return parts.some((_, index) => {
    const parent = parts.slice(0, index + 1).join(".");
    return isContentAttributeKey(parent) || CONTENT_KEYS.has(parent);
  });
}

/** A key the project set itself, or a standard property such as `release`. */
function isOwnKey(key: string): boolean {
  if (METADATA_PREFIXES.some((prefix) => key.startsWith(prefix))) return true;
  if (MORE_NAMESPACES.some((prefix) => key.startsWith(prefix))) return false;
  return isCustomAttributeKey(key) || standardPropertyOf(key) !== undefined;
}

/** The words of one segment: `spanInputs` and `span_inputs` are `span`, `inputs`. */
function words(segment: string): string[] {
  return segment
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[_-]+/);
}

function namesContent(segment: readonly string[]): boolean {
  return segment.some((word) => CONTENT_WORD.test(word));
}
