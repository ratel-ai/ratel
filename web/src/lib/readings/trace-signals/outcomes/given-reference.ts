import { resultFailureOf } from "@/lib/ingest/otlp/derive-tools";
import type { ContentCall } from "@/lib/readings/trace-signals/hallucinations/content-rules";

/**
 * Whether a record a call did not find was given to the agent by a tool: one
 * tool lists RFI-064, the next says it does not exist. The agent sent what it
 * was given, so the "not found" is the tools' fault (`tool_fault`), not a
 * wrong reference. Pure.
 *
 * A reference is an argument that names one record: its key says so (`id`,
 * `number`, `path`…) or its value holds a digit. Short and generic values and
 * dates name nothing. It was given when a call that worked before returned it
 * as a whole value, and did not only repeat what it was sent (a search gives
 * its query back). When the call also sent another reference that no earlier
 * call returned or used and worked, that one may be the made-up one, so the
 * cause stays the agent's.
 *
 * PRIVACY: arguments and results are read in memory; the caller keeps a cause.
 */

interface Leaf {
  key: string;
  value: string;
}

const MIN_CHARS = 3;
/** A result nested deeper than this is not read further. */
const MAX_DEPTH = 12;
const REFERENCE_KEY =
  /(?:^|_)(?:id|ids|key|slug|ref|reference|number|no|code|uuid|path|file|filename|url|uri|email|name)$/;
const DATE = /^\d{4}-\d{2}-\d{2}(?:[t ].*)?$/;
const GENERIC: ReadonlySet<string> = new Set([
  "true",
  "false",
  "null",
  "none",
  "all",
  "any",
  "default",
  "unknown",
  "other",
]);

const parsed = (text: string): unknown => {
  if (!/^\s*[[{]/.test(text)) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const snake = (key: string): string => key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

/** Every string and number in a JSON value, under its nearest key; text that is itself JSON is opened. */
function leavesOf(value: unknown, key = "", depth = 0): Leaf[] {
  if (depth > MAX_DEPTH || value === null || value === undefined) return [];
  if (typeof value === "string") {
    const inner = parsed(value);
    return typeof inner === "string"
      ? [{ key, value: inner.trim().toLowerCase() }]
      : leavesOf(inner, key, depth + 1);
  }
  if (typeof value === "number") return [{ key, value: String(value) }];
  if (Array.isArray(value)) return value.flatMap((item) => leavesOf(item, key, depth + 1));
  if (typeof value === "object")
    return Object.entries(value).flatMap(([name, item]) => leavesOf(item, snake(name), depth + 1));
  return [];
}

const isReference = ({ key, value }: Leaf): boolean =>
  value.length >= MIN_CHARS &&
  !GENERIC.has(value) &&
  !DATE.test(value) &&
  (/\d/.test(value) || REFERENCE_KEY.test(key));

/** Whether an earlier call gave the agent the record this failed call did not find. `earlier`: the session's calls before it. */
export function referenceWasGiven(call: ContentCall, earlier: readonly ContentCall[]): boolean {
  const sent = leavesOf(call.args).filter(isReference);
  if (sent.length === 0) return false;
  const returned = new Set<string>();
  const used = new Set<string>();
  for (const before of earlier) {
    if (before.result === null || resultFailureOf(before.result) !== null) continue;
    const own = new Set(leavesOf(before.args).map((leaf) => leaf.value));
    for (const value of own) used.add(value);
    for (const { value } of leavesOf(before.result)) if (!own.has(value)) returned.add(value);
  }
  return (
    sent.some(({ value }) => returned.has(value)) &&
    sent.every(({ value }) => returned.has(value) || used.has(value))
  );
}
