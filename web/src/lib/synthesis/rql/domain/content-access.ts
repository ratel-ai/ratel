import { isCustomAttributeKey } from "@/lib/ingest/properties/keys";
import type { CheckedSelect } from "./check";
import { RqlCompileError, type RqlError } from "./errors";
import { PROPERTY_SETTINGS, type RqlPropertyCheck } from "./properties";
import { SAFE_ATTRIBUTE_KEYS } from "./safe-keys";

/**
 * What a query may read of the text that spans capture (prompts, messages, tool arguments and
 * results). The caller of the compile says it; the compiler refuses the rest, wherever the query
 * names it: a filter or a group-by on a text tells of the text as a select does.
 *
 * - `allowed`: the reader may read captured text. Every key reads.
 * - `withheld`: the reader may not, or an alert rule runs in a project with content reading off.
 *   Only the safe keys (`safe-keys.ts`) and the trace properties that the project indexed read.
 *
 * Trace properties need no check here: `checkQuery` refuses `properties['name']` of a name that is
 * not indexed, and `runQuery` refuses a page filter on one, for every access.
 */
export type RqlContentAccess = "allowed" | "withheld";

const SAFE: ReadonlySet<string> = new Set(SAFE_ATTRIBUTE_KEYS);

/** Refuses a checked query that can read captured text, unless `access` allows it. */
export function refuseWithheldContent(
  select: CheckedSelect,
  properties: RqlPropertyCheck | undefined,
  access: RqlContentAccess,
): void {
  if (access === "allowed") return;
  // With no project (`"any"`), no name is known to be indexed.
  const indexed = properties === "any" ? [] : (properties?.indexed ?? []);
  const found = withheldRead(select, (key) => SAFE.has(key) || indexed.includes(key));
  if (found) throw new RqlCompileError(refusal(found));
}

/** What a query reads that needs content access: one key, or the whole object. */
type WithheldRead = { key: string } | "attributes";

/** The first read in a checked tree that needs content access. */
function withheldRead(node: unknown, reads: (key: string) => boolean): WithheldRead | null {
  if (node === null || typeof node !== "object") return null;
  const { kind, type, key } = node as { kind?: string; type?: string; key?: { value?: unknown } };
  if (kind === "attribute") {
    const name = String(key?.value);
    if (!reads(name)) return { key: name };
    const { target } = node as { target: { kind: string } };
    // One readable key of the column. Any other target is a read of the whole object.
    return target.kind === "column" ? null : withheldRead(target, reads);
  }
  // The whole object: a select of it, `*`, a count or a test of it, or a column of a subquery.
  if (kind === "column" && type === "attributes") return "attributes";
  for (const child of Object.values(node)) {
    const found = withheldRead(child, reads);
    if (found) return found;
  }
  return null;
}

function refusal(read: WithheldRead): RqlError {
  const key = read === "attributes" ? null : read.key;
  const index =
    key !== null && isCustomAttributeKey(key)
      ? ` Index ${key} as a trace property (${PROPERTY_SETTINGS}), then read properties['${key}'].`
      : "";
  return {
    code: "no_content_access",
    message: `${key === null ? "attributes" : `attributes['${key}']`} can hold captured text, and this query runs with no content access.`,
    fix: `Read a key that never holds captured text, for example attributes['gen_ai.tool.name']: describe_rql_schema lists them.${index} Or get content access: a project admin turns on content reading in project Settings, and gives an API key the content:read permission.`,
  };
}
