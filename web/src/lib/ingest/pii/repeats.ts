import type { PiiType } from "@/lib/ingest/pii/catalogue";
import { trimEdges } from "@/lib/ingest/pii/mask";
import { fieldName, isSentTo } from "@/lib/ingest/pii/rules/field-names";
import type { Detection, PiiFinding, Segment } from "@/lib/ingest/pii/types";

/**
 * A value that one text of a batch gives away, found again in the others. An address is found by
 * the name of its field only, so `{"address": "3 Elm Road, York"}` is masked while "I moved to
 * 3 Elm Road, York" is not, and the reader can undo the mask. The same exact text is masked in the
 * whole batch instead, as the same type: so with the same code.
 *
 * One batch only: nothing is remembered after it, because a memory of values would hold the very
 * data that must not be stored. A text that arrives in another request stays as it is.
 *
 * A wrong match would spread too, and a mask cannot be undone, so only a value that is hard to
 * mistake is looked for: a street with its number, not "Suite 200" or "Warehouse 3"; the
 * `full_name` of a person's record, not a `customer_name`, which is a company as often; a postcode
 * in the form of a country that has letters in it. Cities, dates and credentials do not spread,
 * nor does a type that only a word near it decided, nor a name after "my name is": an assistant
 * says that too.
 *
 * It is looked for in what people and tools wrote only: messages, and the input and output of
 * tools. The name of an agent or a service, an id and a URL are how traces are grouped and
 * followed, and must not depend on what else is in the batch.
 */

const MIN_CHARS = 6;
const MAX_CHARS = 200;
/** The values one batch looks for: more than this is a bulk export, and each costs time. */
const MAX_VALUES = 2000;
/** The lengths looked for at one word: the work per word of text, whatever a batch holds. */
const MAX_LENGTHS = 32;

/** The rules whose finding is a whole value, named by its field. */
const NAMED: ReadonlySet<string> = new Set(["FIELD", "FIELD_IN_TEXT"]);

/** Span attributes that hold what was said, asked or answered, by a word of their name. */
const CONTENT =
  /(^|_)(messages?|prompts?|completions?|contents?|inputs?|outputs?|arguments|args|results?|requests?|responses?|query|question|answer|text|body|transcript|reasoning|instructions?|summary|title|records?|commands?|notes?|comments?)(_|$)/;
/** Fields that say which record, where, or what kind of thing. */
const NOT_CONTENT =
  /(^|_)(?:ids?|uids?|uuid|guid|ur[il]s?|href|links?|path|slug|version|hash|sha|(?:order|invoice|ticket|tracking|reference|ref)(?:_(?:no|nr|num|number))?|(?:agent|service|tool|app|application|server|host|model|product|project|workspace|span|function|skill|operation)(?:_name)?)$/;

/** Whether a value found elsewhere is looked for in this text. */
function isContent({ key, scope, topLevel, title }: Segment): boolean {
  if (title) return false;
  if (key === null) return true;
  const name = fieldName(key);
  if (NOT_CONTENT.test(name)) return false;
  // `{"agent": {"name": …}}`, `gen_ai.agent.name`.
  if (name === "name" && (topLevel || (scope?.name && NOT_CONTENT.test(fieldName(scope.name))))) {
    return false;
  }
  return !topLevel || CONTENT.test(key.split(".").map(fieldName).join("_"));
}

/** Whether the text at `at` is a part of a URL. */
function inUrl(text: string, at: number): boolean {
  const before = text.slice(Math.max(0, at - MAX_CHARS), at);
  return /:\/\/[^\s"'<>]*$/.test(before);
}

/** The names of fields that hold a person's whole name, and not a company's or an app's. */
const FULL_NAME = /(^|_)(?:full_?name|nombre_completo)$/;
/** A second address line: a floor or a suite, that many addresses share. */
const SECOND_LINE = /2$/;
/** A place inside a building or a site, with its number: not where someone lives. */
const UNIT =
  /^(?:suite|unit|apt|apartment|flat|floor|level|room|warehouse|building|block|dock|gate|bay|store|shop|branch|zone|office|locker|box|po box|p\.o\. box)\b/i;
/** A number that stands alone, as a house number does: `3`, `12B`. */
const HOUSE_NUMBER = /(?:^|[\s,])\d{1,5}[A-Za-z]?(?=[\s,]|$)/;
/** United Kingdom, Canada, the Netherlands, Ireland. */
const POSTCODE =
  /^(?:[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}|[A-Z]\d[A-Z][ -]?\d[A-Z]\d|\d{4} ?(?!(?:[KMGT]B|[AP]M)$)[A-Z]{2}|[A-Z]\d[\dW] ?[A-Z\d]{4})$/;

/** A house number and a street of its own: at least three words, and a comma where units are. */
function isStreet(value: string, field: string): boolean {
  if (SECOND_LINE.test(field) || UNIT.test(value)) return false;
  if (!HOUSE_NUMBER.test(value)) return false;
  // `ship_to` holds what is sent as well: "2 large boxes".
  if (isSentTo(field) && !value.includes(",")) return false;
  return (value.match(/\p{L}{2,}/gu) ?? []).length >= 2;
}

/** Whether a value of this type, from this field, is masked again. */
const SPREADS: Partial<Record<PiiType, (value: string, field: string) => boolean>> = {
  ADDRESS: isStreet,
  PERSON_NAME: (value, field) =>
    /\p{L}\s+\p{L}/u.test(value) && !/\d/.test(value) && FULL_NAME.test(fieldName(field)),
  PHONE: (value) => value.replace(/\D/g, "").length >= 9,
  POSTAL_CODE: (value) => POSTCODE.test(value),
};

/** The words of a text. A value is looked for only where a word starts. */
const WORD = /[\p{L}\p{N}]+/gu;
const WORD_CHAR = /[\p{L}\p{N}]/u;

/** The values that start with one word. */
interface SameStart {
  /** Their lengths from that word on, the longest first. */
  lengths: number[];
  /** From that word on, to the type and to what stands before the word: the `(` of `(555) …`. */
  values: Map<string, { type: PiiType; lead: string }>;
}

/** The values to look for, by their first word. */
export type Repeats = ReadonlyMap<string, SameStart>;

/** The values of a batch that are masked wherever they are, from what was found in it. */
export function repeatsOf(
  segments: readonly Segment[],
  detections: readonly (readonly Detection[])[],
): Repeats {
  const repeats = new Map<string, SameStart>();
  let count = 0;
  for (const [i, segment] of segments.entries()) {
    // A number is a time or a count as often as a phone.
    if (segment.numeric) continue;
    for (const detection of detections[i] ?? []) {
      if (!Array.isArray(detection)) continue;
      for (const finding of detection as readonly PiiFinding[]) {
        if (count >= MAX_VALUES) return sorted(repeats);
        const spreads = finding.type === "CUSTOM" ? undefined : SPREADS[finding.type];
        if (!spreads || !finding.rule || !NAMED.has(finding.rule)) continue;
        // JSON in a text whose braces were cut: the record of the field is a guess.
        if (finding.rule === "FIELD_IN_TEXT" && finding.field === undefined) continue;
        const field = finding.rule === "FIELD" ? segment.key : (finding.field ?? null);
        if (field === null) continue;
        const value = trimEdges(segment.text.slice(finding.start, finding.end));
        if (value.length < MIN_CHARS || value.length > MAX_CHARS || !spreads(value, field)) {
          continue;
        }
        const first = value.match(WORD)?.[0];
        if (!first) continue;
        const at = value.indexOf(first);
        const rest = value.slice(at);
        const same: SameStart = repeats.get(first) ?? { lengths: [], values: new Map() };
        if (same.values.has(rest)) continue;
        if (!same.lengths.includes(rest.length)) {
          if (same.lengths.length >= MAX_LENGTHS) continue;
          same.lengths.push(rest.length);
        }
        same.values.set(rest, { type: finding.type as PiiType, lead: value.slice(0, at) });
        repeats.set(first, same);
        count++;
      }
    }
  }
  return sorted(repeats);
}

function sorted(repeats: Map<string, SameStart>): Repeats {
  for (const same of repeats.values()) same.lengths.sort((a, b) => b - a);
  return repeats;
}

/** Where the values stand in one segment, as whole words. */
export function findRepeats(segment: Segment, repeats: Repeats): PiiFinding[] {
  const out: PiiFinding[] = [];
  // An id is masked whole or not at all, and the name of a field only by what has a shape.
  if (repeats.size === 0 || segment.identity || segment.asKey || segment.numeric) return out;
  const { text } = segment;
  if (text.length < MIN_CHARS || !isContent(segment)) return out;
  for (const word of text.matchAll(WORD)) {
    const same = repeats.get(word[0]);
    if (!same) continue;
    for (const length of same.lengths) {
      const end = word.index + length;
      if (end > text.length || WORD_CHAR.test(text.charAt(end))) continue;
      const hit = same.values.get(text.slice(word.index, end));
      if (!hit || inUrl(text, word.index)) continue;
      const { type, lead } = hit;
      const start = text.endsWith(lead, word.index) ? word.index - lead.length : word.index;
      out.push({ type, start, end, confidence: 0.8, source: "rule", rule: "REPEAT" });
      break;
    }
  }
  return out;
}
