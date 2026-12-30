import { RATEL_PROMPT } from "@/lib/ingest/otlp/constants";
import { isContentAttributeKey } from "@/lib/ingest/otlp/content-keys";
import { ARGUMENT_KEYS, RESULT_KEYS } from "@/lib/ingest/otlp/derive-tools";
import { isContentNamedKey } from "@/lib/ingest/properties/keys";
import type { CheckedSelect } from "./check";
import { RqlCompileError, type RqlError } from "./errors";
import type { RqlPageFilter } from "./page-filter";

/**
 * What a query may read of the text that spans capture (prompts, messages, tool arguments and
 * results). The caller of the compile says it; the compiler refuses the rest, wherever the query
 * names it: a filter or a group-by on a text tells of the text as a select does.
 *
 * - `allowed`: the reader may read captured text. Every key reads.
 * - `withheld`: the reader may not, or an alert rule runs in a project with content reading off.
 *   A key of captured text and the whole `attributes` object are refused. Every other key reads,
 *   the project's own keys and its trace properties too.
 */
export type RqlContentAccess = "allowed" | "withheld";

/** Which prompt and version ran: names, never the text of a prompt. */
const PROMPT_NAMES: ReadonlySet<string> = new Set([
  "gen_ai.prompt.name",
  "gen_ai.prompt.version",
  ...Object.values(RATEL_PROMPT),
]);
/** The keys of captured text of the other conventions that ingest reads. */
const OTHER_CONTENT_KEYS: ReadonlySet<string> = new Set([
  ...ARGUMENT_KEYS,
  ...RESULT_KEYS,
  "gcp.vertex.agent.llm_request",
  "gcp.vertex.agent.llm_response",
]);
/** A word of a key that names captured text, as in `tool_arguments` or `ai.prompt.tools`. */
const CONTENT_WORD =
  /^(prompts?|completions?|messages?|contents?|text|body|input|output|response|query|queries|instructions?|arguments|args|parameters|results?|documents?|choices?|questions?|answers?|transcripts?)$/;
/** A last word that names a measure or an identity of the text, as in `input_tokens`. */
const MEASURE_WORD =
  /^(tokens?|counts?|total|size|length|chars|bytes|ms|duration|cost|usd|ids?|name|version|model|type|kind|role|format|status|code|hash|reasons?)$/;

/** Refuses a checked query that reads captured text, unless `access` allows it. */
export function refuseWithheldContent(
  select: CheckedSelect,
  filter: RqlPageFilter,
  access: RqlContentAccess,
): void {
  if (access === "allowed") return;
  const found = capturedRead(select) ?? capturedFilter(filter);
  if (found) throw new RqlCompileError(refusal(found));
}

/** The first read of captured text in a checked tree, as the query writes it. */
function capturedRead(node: unknown): string | null {
  if (node === null || typeof node !== "object") return null;
  const { kind, type, key } = node as { kind?: string; type?: string; key?: { value?: unknown } };
  const name = String(key?.value);
  if (kind === "property") return holdsCapturedText(name) ? `properties['${name}']` : null;
  if (kind === "attribute") {
    if (holdsCapturedText(name)) return `attributes['${name}']`;
    const { target } = node as { target: { kind: string } };
    // One readable key of the column. Any other target is a read of the whole object.
    return target.kind === "column" ? null : capturedRead(target);
  }
  // The whole object: a select of it, `*`, a count or a test of it, or a column of a subquery.
  if (kind === "column" && type === "attributes") return "attributes";
  for (const child of Object.values(node)) {
    const found = capturedRead(child);
    if (found) return found;
  }
  return null;
}

/** A page filter on a property tells of its values, as a condition of the text does. */
function capturedFilter(filter: RqlPageFilter): string | null {
  const names = [...Object.keys(filter.properties ?? {}), ...(filter.withoutProperties ?? [])];
  const name = names.find(holdsCapturedText);
  if (name !== undefined) return `The filter on properties['${name}']`;
  for (const clause of filter.and ?? []) {
    const found = capturedFilter(clause);
    if (found) return found;
  }
  return null;
}

/**
 * A key of captured text, a key under one (`gen_ai.input.messages.0.parts`), or a key whose name
 * says so. An agent names its keys as it wants, so the name decides for a key Ratel does not know.
 */
function holdsCapturedText(key: string): boolean {
  if (PROMPT_NAMES.has(key)) return false;
  if (isContentNamedKey(key) || namesContent(key)) return true;
  const parts = key.split(".");
  return parts.some((_, index) => {
    const parent = parts.slice(0, index + 1).join(".");
    return isContentAttributeKey(parent) || OTHER_CONTENT_KEYS.has(parent);
  });
}

function namesContent(key: string): boolean {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[._-]+/);
  return words.some((word) => CONTENT_WORD.test(word)) && !MEASURE_WORD.test(words.at(-1) ?? "");
}

function refusal(read: string): RqlError {
  return {
    code: "no_content_access",
    message: `${read} can hold captured text. It needs content reading, a setting of the project, and an API key also needs the content:read permission.`,
    fix: "A project admin turns on content reading in project Settings, and gives an API key the content:read permission. Or read only keys with no captured text, for example attributes['gen_ai.tool.name'] or attributes['error.type'].",
  };
}
