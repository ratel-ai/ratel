import type { TurnContent } from "@/lib/readings/trace-signals/hallucinations/content-rules";
import { idsIn, numbersIn } from "@/lib/readings/trace-signals/hallucinations/content-rules";

/**
 * Whether the agent made up the record a call did not find (pure). "Not
 * found" alone does not say so: the person may have mistyped the id, or the
 * record may be gone since a tool returned it. It is the agent's when the
 * trace shows it: an id it sent is in no message, no earlier result and not in
 * its setup (`inventedReference`), or, where no conversation was sent, the
 * agent went and looked the id up right after, and the same tool then worked
 * (`lookedUpAfter`).
 */

/** An argument that names a record: `id`, `project_id`, `repoSlug`, `selector`. */
const NAMES_A_RECORD =
  /(?:^|[_-])(?:ids?|ref|reference|key|slug|uuid|guid|handle|path|selector)$|(?:Ids?|Ref|Reference|Key|Slug|Uuid|Guid|Handle|Path|Selector)$/;
/** One that may: `order_number` names a record, `page_number` and `country_code` do not, so its value has to look like an id. */
const MAY_NAME_A_RECORD = /(?:^|[_-])(?:number|code)$|(?:Number|Code)$/;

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

const namesRecord = ({ key, value }: Sent): boolean =>
  NAMES_A_RECORD.test(key) ||
  (MAY_NAME_A_RECORD.test(key) && value.length >= SHORT && /\d/.test(value)) ||
  idsIn(value).length === 1;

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

/** Shorter than this, a run of digits is no phone number. */
const PHONE_MIN = 9;
const digitsOf = (text: string): string => text.replace(/\D/g, "");

/** Whether a text gives the value's number in another writing: "ticket 4521" for TKT-4521, "(415) 555-0100" for +14155550100. */
function givesNumber(value: string, texts: readonly string[]): boolean {
  const [id] = idsIn(value);
  const number = id === value.toUpperCase() ? id.slice(id.indexOf("-") + 1).replace(/^0+/, "") : "";
  if (number.length >= 2 && texts.some((text) => numbersIn(text).includes(number))) return true;
  const phone = /^[+\d\s().-]+$/.test(value) ? digitsOf(value) : "";
  return (
    phone.length >= PHONE_MIN &&
    texts.some((text) =>
      (text.match(/\+?\(?\d[\d\s().-]{7,}\d/g) ?? [])
        .map(digitsOf)
        .some((one) => one.length >= PHONE_MIN && (one.endsWith(phone) || phone.endsWith(one))),
    )
  );
}

const hasSource = (value: string, texts: readonly string[]): boolean =>
  isIn(value, texts) || givesNumber(value, texts);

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
  if (named.some(({ value }) => hasSource(value, content.asks))) return false;
  const records = named.length > 0 ? named : values.filter(namesRecord);
  const sources = [
    content.setup ?? "",
    ...content.asks,
    ...content.calls.slice(0, callIndex).flatMap((earlier) => earlier.result ?? []),
  ];
  const unsourced = records.filter(({ value }) => !hasSource(value, sources));
  // An error that names none may be about any of them, the person's own too.
  return unsourced.length > 0 && (named.length > 0 || unsourced.length === records.length);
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
