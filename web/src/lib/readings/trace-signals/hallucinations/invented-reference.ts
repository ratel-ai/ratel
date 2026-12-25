import type { TurnContent } from "@/lib/readings/trace-signals/hallucinations/content-rules";
import { idsIn } from "@/lib/readings/trace-signals/hallucinations/content-rules";

/**
 * Whether the agent made up the record a call did not find (pure). "Not
 * found" alone does not say so: the person may have mistyped the id, or the
 * record may be gone since a tool returned it. It is the agent's when the
 * trace shows it: an id it sent is in no message, no earlier result and not in
 * its setup (`inventedReference`), or, where no conversation was sent, the
 * agent went and looked the id up right after, and the same tool then worked
 * (`lookedUpAfter`).
 */

/** An argument that names a record: `id`, `project_id`, `rfiNumber`, `repoSlug`, `selector`. */
const NAMES_A_RECORD =
  /(?:^|[_-])(?:ids?|number|ref|reference|key|slug|uuid|guid|code|handle|path|selector)$|(?:Ids?|Number|Ref|Reference|Key|Slug|Uuid|Guid|Code|Handle|Path|Selector)$/;

/** Shorter than this, a value is looked for as a word of its own: "12" is in most texts. */
const SHORT = 4;

interface Sent {
  key: string;
  value: string;
}

function sentValues(value: unknown, key = ""): Sent[] {
  if (Array.isArray(value)) return value.flatMap((item) => sentValues(item, key));
  if (value !== null && typeof value === "object")
    return Object.entries(value).flatMap(([name, item]) => sentValues(item, name));
  return typeof value === "string" || typeof value === "number"
    ? [{ key, value: String(value) }]
    : [];
}

/** An id as people write it in any way: "rfi 99", "RFI-099" and "Rfi_099" are one. */
const plain = (text: string): string =>
  text
    .toLowerCase()
    .replace(/(^|[^\p{L}\p{N}])0+(?=\d)/gu, "$1")
    .replace(/[^\p{L}\p{N}]+/gu, "");

function isIn(value: string, texts: readonly string[]): boolean {
  const wanted = plain(value);
  if (wanted === "") return true;
  return texts.some((text) =>
    wanted.length < SHORT
      ? text.split(/[^\p{L}\p{N}]+/u).some((word) => plain(word) === wanted)
      : plain(text).includes(wanted),
  );
}

/** True when an id the call sent came from nowhere the trace shows; false when each has a source, or it sent none. */
export function inventedReference(content: TurnContent, callIndex: number): boolean {
  const call = content.calls[callIndex];
  if (!call) return false;
  const values = sentValues(call.args);
  // The error may say which one was not there; the others of the call are then not in question.
  const named = values.filter(
    ({ value }) => value.length >= SHORT && isIn(value, [call.result ?? ""]),
  );
  // "No RFI-041 on PRJ-2041" after "Any update on RFI-041?": the record not found is the person's.
  if (named.some(({ value }) => isIn(value, content.asks))) return false;
  const records =
    named.length > 0
      ? named
      : values.filter(({ key, value }) => NAMES_A_RECORD.test(key) || idsIn(value).length === 1);
  const sources = [
    content.setup ?? "",
    ...content.asks,
    ...content.calls.slice(0, callIndex).flatMap((earlier) => earlier.result ?? []),
  ];
  return records.some(({ value }) => !isIn(value, sources));
}

/** After the call failed, another tool worked and then this one did: the agent had not looked the id up first. */
export function lookedUpAfter(
  steps: ReadonlyArray<{ ordinal: number; tool: string | null; ok: boolean }>,
  ordinal: number,
  tool: string,
): boolean {
  const later = steps.filter((step) => step.ordinal > ordinal && step.ok && step.tool !== null);
  const again = later.findIndex((step) => step.tool === tool);
  return later.slice(0, Math.max(0, again)).length > 0;
}
