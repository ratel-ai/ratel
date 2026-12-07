/**
 * The text as the rules read it: a JSON escape (`ana@example.com`) is the character it
 * stands for, and a character with a compatibility form (full-width `４１１１`, `ａ`) is that
 * form. Telemetry carries both: JSON written after prose is not opened as JSON, so its escapes
 * stay in the text, and Japanese, Chinese and Korean input methods type full-width digits.
 *
 * Each character of the view knows where it came from in the raw text, so a finding is masked
 * over the raw characters, whatever they look like.
 */

export interface ReadableText {
  text: string;
  /** The raw range of a range of `text`. */
  raw(start: number, end: number): [number, number];
}

/** The code unit of a `\uXXXX` escape at `at`, or null. */
function escapeAt(raw: string, at: number): number | null {
  if (raw[at] !== "\\" || raw[at + 1] !== "u") return null;
  const hex = raw.slice(at + 2, at + 6);
  return /^[0-9A-Fa-f]{4}$/.test(hex) ? Number.parseInt(hex, 16) : null;
}

/** Plain ASCII with no escape reads as it is: most telemetry stops here. */
function asIs(raw: string): boolean {
  return !raw.includes("\\u") && /^[\x00-\x7f]*$/.test(raw);
}

/** The text the rules read, or null when it is the raw text itself. */
export function readable(raw: string): ReadableText | null {
  if (asIs(raw)) return null;
  let text = "";
  /** For each UTF-16 unit of `text`: the raw range it came from. */
  const from: number[] = [];
  const to: number[] = [];
  let changed = false;
  for (let i = 0; i < raw.length; ) {
    let chunk: string;
    let length: number;
    const unit = escapeAt(raw, i);
    if (raw[i] === "\\" && raw[i + 1] === "\\") {
      // An escaped backslash: what follows it is text, not an escape.
      chunk = "\\\\";
      length = 2;
    } else if (unit !== null) {
      length = 6;
      chunk = String.fromCharCode(unit);
      // A character outside the basic plane is written as two escapes.
      if (unit >= 0xd800 && unit <= 0xdbff) {
        const low = escapeAt(raw, i + 6) ?? -1;
        if (low >= 0xdc00 && low <= 0xdfff) {
          chunk += String.fromCharCode(low);
          length = 12;
        }
      }
      changed = true;
    } else {
      const point = String.fromCodePoint(raw.codePointAt(i) ?? 0);
      length = point.length;
      chunk = point.normalize("NFKC");
      if (chunk !== point) changed = true;
    }
    for (let unit = 0; unit < chunk.length; unit++) {
      from.push(i);
      to.push(i + length);
    }
    text += chunk;
    i += length;
  }
  if (!changed) return null;
  return {
    text,
    raw(start, end) {
      if (end <= start) return [from[start] ?? raw.length, from[start] ?? raw.length];
      return [from[start], to[end - 1]];
    },
  };
}
