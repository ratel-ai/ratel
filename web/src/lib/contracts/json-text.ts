/** Words about JSON from outside, which may hold anything. */

const SHOWN_CHARS = 80;

export const NUL_PROBLEM = "A name or a value has a NUL character. Remove it.";

/** PostgreSQL has no text with a NUL: one that passes here fails where it is stored or compared. */
export function hasNoNul(value: string): boolean {
  return !value.includes("\0");
}

export const ONE_LINE_PROBLEM =
  "A name is one line of plain text: remove the line break, the control character or the direction mark.";

/** A control character, a line or paragraph separator, or a mark that changes the direction of text. */
const NOT_ONE_LINE = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;
const NOT_ONE_LINE_RUNS = new RegExp(`${NOT_ONE_LINE.source}+`, "gu");

/** Whether a text is one line with no control character and no direction mark. A NUL is a control character. */
export function isOneLine(value: string): boolean {
  return !NOT_ONE_LINE.test(value);
}

/** A text as one line: each run of the characters {@link isOneLine} refuses is one space. */
export function asOneLine(value: string): string {
  return value.replace(NOT_ONE_LINE_RUNS, " ").trim();
}

export const RESERVED_KEY_PROBLEM = 'The key "__proto__" is a reserved name: remove it.';

/**
 * Why JSON from outside cannot be parsed, or null: an object of it, at any depth, has the key
 * `__proto__`. A schema leaves that key out of what it gives, so a filter under it would not apply.
 */
export function reservedKeyProblem(value: unknown): string | null {
  const seen = new Set<object>();
  const open: unknown[] = [value];
  while (open.length > 0) {
    const next = open.pop();
    if (typeof next !== "object" || next === null || seen.has(next)) continue;
    seen.add(next);
    if (Object.hasOwn(next, "__proto__")) return RESERVED_KEY_PROBLEM;
    for (const inner of Array.isArray(next) ? next : Object.values(next)) open.push(inner);
  }
  return null;
}

/** A wrong value as an error names it. Never `String(value)`: an object's `toString` may be no function. */
export function shownValue(value: unknown): string {
  switch (typeof value) {
    case "string":
      return value.length > SHOWN_CHARS ? `${value.slice(0, SHOWN_CHARS)}…` : value;
    case "object":
      return value === null ? "null" : Array.isArray(value) ? "a list" : "an object";
    case "number":
    case "boolean":
    case "undefined":
      return `${value}`;
    default:
      return typeof value;
  }
}
