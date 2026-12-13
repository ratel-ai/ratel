/**
 * What a map drawn in SVG needs and a page would give it: text on lines that fit a box, and an
 * arrow with round turns. The server draws the map, so there is nothing to measure in.
 */

export interface Point {
  x: number;
  y: number;
}

/** How round an arrow turns, in px. */
export const TURN = 10;

/**
 * A name on as many lines as it needs, `maxLines` at most. A longer name loses its middle and
 * not its end: two names with one prefix must not look the same. `measure` gives a text's width
 * in px at the map's size of text; no letter is narrower than a space.
 */
export function nameLines(
  name: string,
  width: number,
  maxLines: number,
  measure: (text: string) => number = nameWidth,
): string[] {
  const whole = wrapName(name, width, measure);
  if (whole.length <= maxLines) return whole;
  const chars = [...name];
  // More letters than this never fit, however long the name is.
  const most = Math.min(chars.length - 1, Math.ceil((maxLines * width) / measure(" ")));
  for (let kept = most; kept > 0; kept--) {
    const head = chars.slice(0, Math.ceil(kept / 2)).join("");
    const tail = chars.slice(chars.length - Math.floor(kept / 2)).join("");
    const short = `${head.trimEnd()}… ${tail.trimStart()}`;
    if (measure(short) > maxLines * width) continue;
    const lines = wrapName(short, width, measure);
    if (lines.length <= maxLines) return lines;
  }
  return ["…"];
}

/** About how wide a name is, in px, at 12px semibold: each kind of letter counts a little more than it takes. */
export function nameWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    if (/[ iIjl.,:;'|!()[\]]/.test(char)) width += 4;
    else if (/[frt\-/]/.test(char)) width += 5.3;
    else if (/[mwMW…@%&]/.test(char)) width += 11.4;
    else if (/[A-Z]/.test(char)) width += 8.8;
    else if (/[\x20-\x7e]/.test(char)) width += 7.5;
    else if (/\p{Extended_Pictographic}/u.test(char)) width += 17;
    else width += 13;
  }
  return width;
}

/** The points as one SVG path with round turns. */
export function roundedPath(points: readonly Point[]): string {
  const [start, ...rest] = points;
  let path = `M${at(start)}`;
  rest.forEach((corner, index) => {
    const next = rest[index + 1];
    if (next) {
      path += ` L${at(toward(corner, points[index]))} Q${at(corner)} ${at(toward(corner, next))}`;
    } else {
      path += ` L${at(corner)}`;
    }
  });
  return path;
}

// — Helpers ——————————————————————————————————————————————————————————————————

/** Breaks between words, and after the _, -, . or / of an id; inside a word only when it must. */
function wrapName(name: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const part of name.match(/\s+|[^\s_\-./]*[_\-./]+|[^\s_\-./]+/g) ?? []) {
    if (measure(line + part.trimEnd()) <= width) {
      line += part;
      continue;
    }
    if (line.trim()) lines.push(line.trim());
    line = "";
    for (const char of part.trimStart()) {
      if (measure(line + char) > width) {
        lines.push(line);
        line = "";
      }
      line += char;
    }
  }
  if (line.trim()) lines.push(line.trim());
  return lines;
}

/** The point where a turn at `corner` starts, on the way to `other`: at most half of it. */
function toward(corner: Point, other: Point): Point {
  const length = Math.hypot(other.x - corner.x, other.y - corner.y);
  if (length === 0) return corner;
  const share = Math.min(TURN, length / 2) / length;
  return {
    x: corner.x + (other.x - corner.x) * share,
    y: corner.y + (other.y - corner.y) * share,
  };
}

function at({ x, y }: Point): string {
  return `${round(x)},${round(y)}`;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}
