const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The value without the characters that Postgres does not store: NUL and a half of a pair. */
export function storable<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_key, item) => {
      if (typeof item === "string") return storableText(item);
      if (item === null || typeof item !== "object" || Array.isArray(item)) return item;
      return Object.fromEntries(
        Object.entries(item).map(([key, entry]) => [storableText(key), entry]),
      );
    }),
  );
}

/**
 * At most `max` UTF-16 code units of the text, cut before the character (grapheme cluster) that
 * crosses the limit: a cut never holds half of an emoji, which Postgres refuses, or a letter
 * without its accent. A single character longer than the limit is cut between its code points.
 * Null for no text.
 */
export function cutText(text: string, max: number): string;
export function cutText(text: string | null | undefined, max: number): string | null;
export function cutText(text: string | null | undefined, max: number): string | null {
  if (text == null) return null;
  if (text.length <= max) return text;
  if (max <= 0) return "";
  // Whether the limit is a boundary depends on the text before it and on the code point at it.
  const { index } = GRAPHEMES.segment(text.slice(0, max + 2)).containing(max) ?? { index: max };
  if (index > 0) return text.slice(0, index);
  return text.slice(0, splitsPair(text, max) ? max - 1 : max);
}

/**
 * As `storable`, for a row that goes to the driver as it is: a `Date`, a `Buffer` and any other
 * object that is not plain stay the same object, and so does a value that needed no change.
 */
export function storableRow<T>(value: T): T {
  return storableDeep(value) as T;
}

function storableDeep(value: unknown): unknown {
  if (typeof value === "string") return storableText(value);
  if (Array.isArray(value)) {
    let changed = false;
    const items = value.map((item) => {
      const stored = storableDeep(item);
      changed ||= stored !== item;
      return stored;
    });
    return changed ? items : value;
  }
  if (!isPlainObject(value)) return value;
  let changed = false;
  const entries = Object.entries(value).map(([key, item]) => {
    const storedKey = storableText(key);
    const stored = storableDeep(item);
    changed ||= storedKey !== key || stored !== item;
    return [storedKey, stored] as const;
  });
  return changed ? Object.fromEntries(entries) : value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Whether a cut at `at` falls between the two halves of a surrogate pair. */
function splitsPair(text: string, at: number): boolean {
  const before = text.charCodeAt(at - 1);
  const after = text.charCodeAt(at);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

function storableText(text: string): string {
  if (!text.includes("\0") && text.isWellFormed()) return text;
  return text.replaceAll("\0", "").toWellFormed();
}
