import { RATEL_PROMPT } from "@/lib/ingest/otlp/constants";
import { isContentAttributeKey, isContentFreeAttributeKey } from "@/lib/ingest/otlp/content-keys";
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
 * - `withheld`: the reader may not. Only the keys that Ratel knows to hold no captured text read:
 *   the project's own keys and its trace properties are withheld too, as `get_span` withholds them.
 * - `unattended`: a run with no reader (an alert rule) in a project that turned content reading
 *   off. The project's own keys and properties read, captured text does not.
 */
export type RqlContentAccess = "allowed" | "withheld" | "unattended";

/** The resource keys that ingest itself keeps on a span: where and which release it ran. */
const RELEASE_KEYS: ReadonlySet<string> = new Set([
  "deployment.environment.name",
  "deployment.environment",
  "deployment.id",
  "service.namespace",
  "service.version",
  "vcs.ref.head.name",
  "vcs.ref.head.revision",
  "vcs.repository.name",
]);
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

/** Refuses a checked query that reads more than `access` allows. */
export function refuseWithheldContent(
  select: CheckedSelect,
  filter: RqlPageFilter,
  access: RqlContentAccess,
): void {
  if (access === "allowed") return;
  const found = withheldRead(select, access) ?? withheldFilter(filter, access);
  if (found) throw new RqlCompileError(refusal(found, access));
}

/** The first read in a checked tree that `access` does not allow, as the query writes it. */
function withheldRead(node: unknown, access: RqlContentAccess): string | null {
  if (node === null || typeof node !== "object") return null;
  const { kind, type, key } = node as { kind?: string; type?: string; key?: { value?: unknown } };
  if (kind === "attribute") {
    const name = String(key?.value);
    if (!readable(name, access)) return `attributes['${name}']`;
    const { target } = node as { target: { kind: string } };
    // One readable key of the column. Any other target is a read of the whole object.
    return target.kind === "column" ? null : withheldRead(target, access);
  }
  if (kind === "property") {
    const name = String(key?.value);
    return access === "unattended" && !holdsCapturedText(name) ? null : `properties['${name}']`;
  }
  // The whole object: a select of it, `*`, a count or a test of it, or a column of a subquery.
  if (kind === "column" && type === "attributes") return "attributes";
  for (const child of Object.values(node)) {
    const found = withheldRead(child, access);
    if (found) return found;
  }
  return null;
}

/** A page filter on trace properties tells of their values, as a condition of the text does. */
function withheldFilter(filter: RqlPageFilter, access: RqlContentAccess): string | null {
  if (access === "unattended") return null;
  const [name] = [...Object.keys(filter.properties ?? {}), ...(filter.withoutProperties ?? [])];
  if (name !== undefined) return `The filter on properties['${name}']`;
  for (const clause of filter.and ?? []) {
    const found = withheldFilter(clause, access);
    if (found) return found;
  }
  return null;
}

function readable(key: string, access: RqlContentAccess): boolean {
  if (holdsCapturedText(key)) return false;
  return access === "unattended" || isContentFreeAttributeKey(key) || RELEASE_KEYS.has(key);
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

function refusal(read: string, access: RqlContentAccess): RqlError {
  const instead =
    "Or read only keys with no captured text, for example attributes['gen_ai.tool.name'] or attributes['error.type'].";
  if (access === "unattended")
    return {
      code: "no_content_access",
      message: `${read} can hold captured text, and content reading is off in the settings of this project.`,
      fix: `A project admin turns on content reading in project Settings. ${instead}`,
    };
  return {
    code: "no_content_access",
    message: `${read} needs content access, which this caller does not have: the content:read permission of an API key, and content reading turned on in the project.`,
    fix: `A project admin turns on content reading in project Settings, and an API key needs the content:read permission. ${instead}`,
  };
}
