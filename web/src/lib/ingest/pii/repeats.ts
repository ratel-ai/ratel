import type { PiiType } from "@/lib/ingest/pii/catalogue";
import { fieldName } from "@/lib/ingest/pii/rules/field-names";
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
 * A wrong match would spread too, so a value must be hard to mistake: a full name, not "Summer"; a
 * whole address, not "Central"; a postcode with letters and digits, not a number. Cities, dates and
 * credentials do not spread, nor does a type that only a word near it decided.
 */

const MIN_CHARS = 6;
const MAX_CHARS = 200;
/** The values one batch looks for: more than this is a bulk export, and each costs time. */
const MAX_VALUES = 2000;

/** The rules whose finding is a whole value, named by its field or by "my name is". */
const NAMED: ReadonlySet<string> = new Set(["FIELD", "FIELD_IN_TEXT", "NAME_INTRO"]);

const SPREADS: Partial<Record<PiiType, (value: string) => boolean>> = {
  ADDRESS: (value) => /\d/.test(value) && /\p{L}/u.test(value) && /\s/.test(value),
  PERSON_NAME: (value) => /\p{L}\s+\p{L}/u.test(value) && !/\d/.test(value),
  PHONE: (value) => value.replace(/\D/g, "").length >= 9,
  POSTAL_CODE: (value) => /\d/.test(value) && /[A-Za-z]/.test(value),
};

/** The words of a text. A value is looked for only where a word starts. */
const WORD = /[\p{L}\p{N}]+/gu;
const EDGES = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
const WORD_CHAR = /[\p{L}\p{N}]/u;

/** The values to look for, by their first word, the longest first. */
export type Repeats = ReadonlyMap<string, readonly { value: string; type: PiiType }[]>;

/** The values of a batch that are masked wherever they are, from what was found in it. */
export function repeatsOf(
  segments: readonly Segment[],
  detections: readonly (readonly Detection[])[],
): Repeats {
  const types = new Map<string, PiiType>();
  for (const [i, segment] of segments.entries()) {
    for (const detection of detections[i] ?? []) {
      if (!Array.isArray(detection)) continue;
      for (const finding of detection as readonly PiiFinding[]) {
        const spreads = finding.type === "CUSTOM" ? undefined : SPREADS[finding.type];
        if (!spreads || !finding.rule || !NAMED.has(finding.rule)) continue;
        // `name` is a product's or a company's too: only the field itself is masked.
        if (finding.rule === "FIELD" && segment.key !== null && fieldName(segment.key) === "name") {
          continue;
        }
        const value = segment.text.slice(finding.start, finding.end).replace(EDGES, "");
        if (value.length < MIN_CHARS || value.length > MAX_CHARS || !spreads(value)) continue;
        if (types.size >= MAX_VALUES) break;
        if (!types.has(value)) types.set(value, finding.type as PiiType);
      }
    }
  }
  const repeats = new Map<string, { value: string; type: PiiType }[]>();
  for (const [value, type] of types) {
    const first = value.match(WORD)?.[0];
    if (!first) continue;
    const same = repeats.get(first);
    if (same) same.push({ value, type });
    else repeats.set(first, [{ value, type }]);
  }
  for (const same of repeats.values()) same.sort((a, b) => b.value.length - a.value.length);
  return repeats;
}

/** Where the values stand in one segment, as whole words. */
export function findRepeats(segment: Segment, repeats: Repeats): PiiFinding[] {
  const out: PiiFinding[] = [];
  // An id is masked whole or not at all, and the name of a field only by what has a shape.
  if (repeats.size === 0 || segment.identity || segment.asKey || segment.numeric) return out;
  const { text } = segment;
  if (text.length < MIN_CHARS) return out;
  for (const word of text.matchAll(WORD)) {
    const start = word.index;
    for (const { value, type } of repeats.get(word[0]) ?? []) {
      const end = start + value.length;
      if (!text.startsWith(value, start) || WORD_CHAR.test(text.charAt(end))) continue;
      out.push({ type, start, end, confidence: 0.8, source: "rule", rule: "REPEAT" });
      break;
    }
  }
  return out;
}
