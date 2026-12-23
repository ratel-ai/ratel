import { scan } from "../../code-agents/domain/key-anchors";

/**
 * A source file as the rules of the MCP servers read it (no I/O): its code with comments left out
 * and strings blanked, each string by where it starts, and the bracket groups with their named
 * parts. A rule matches the code, so a server in a comment or in a string is never one.
 */

/** A `{…}`, `(…)` or `[…]` group with its named parts at its own depth. */
export type Group = {
  open: number;
  close: number;
  kind: "{" | "(" | "[";
  /** The keys of an object, or the keyword arguments of a Python call: where each value starts. */
  entries: Map<string, number>;
  /** Where each part starts: an argument, an element, a property. */
  parts: number[];
};

export type Code = {
  python: boolean;
  skeleton: string;
  /** The group that opens at an offset. */
  groups: ReadonlyMap<number, Group>;
  /** The whole string that starts at an offset; null for no string, or one with `${…}` in it. */
  stringAt(at: number): string | null;
  /** The first string at or after an offset, with where it starts. */
  nextString(from: number): { start: number; content: string } | null;
};

const PROPERTY = /\s*(?:async\s+)?(?:(["'])\s?\1|([A-Za-z_$][\w$]*))\s*(:|\(|,|\}|$)/y;
const KEYWORD = /\s*([A-Za-z_]\w*)\s*=(?!=)\s*/y;
const CLOSES: Readonly<Record<string, string>> = { "}": "{", ")": "(", "]": "[" };

export function readCode(path: string, text: string): Code {
  const python = path.endsWith(".py");
  const { skeleton, strings } = scan(path, text);
  const byStart = new Map(strings.map((string) => [string.start, string.content]));
  const stringAt = (at: number) => {
    const content = byStart.get(at);
    if (content === undefined) return null;
    if (skeleton[at] === "`" && content.includes("${")) return null;
    return content;
  };
  return {
    python,
    skeleton,
    groups: groupsOf(skeleton, python, (at) => byStart.get(at) ?? null),
    stringAt,
    nextString(from) {
      const next = strings.find((string) => string.start >= from);
      return next ? { start: next.start, content: next.content } : null;
    },
  };
}

/** The offset of the first character at or after `at` that is no space. */
export function skipSpace(skeleton: string, at: number): number {
  let i = at;
  while (i < skeleton.length && /\s/.test(skeleton[i])) i++;
  return i;
}

function groupsOf(
  skeleton: string,
  python: boolean,
  content: (at: number) => string | null,
): Map<number, Group> {
  const groups = new Map<number, Group>();
  const stack: Group[] = [];
  const startPart = (group: Group, from: number) => {
    const at = skipSpace(skeleton, from);
    if (CLOSES[skeleton[at]] !== undefined || at >= skeleton.length) return;
    group.parts.push(at);
    if (group.kind === "{") {
      PROPERTY.lastIndex = from;
      const match = PROPERTY.exec(skeleton);
      const key = match ? (match[2] ?? content(at)) : null;
      if (!match || !key) return;
      const colon = match[3] === ":";
      // A shorthand (`description,`) and a method (`execute(…)`) name themselves.
      group.entries.set(key, colon ? skipSpace(skeleton, PROPERTY.lastIndex) : at);
    } else if (group.kind === "(" && python) {
      KEYWORD.lastIndex = from;
      const match = KEYWORD.exec(skeleton);
      if (match) group.entries.set(match[1], KEYWORD.lastIndex);
    }
  };
  for (let i = 0; i < skeleton.length; i++) {
    const char = skeleton[i];
    if (char === "{" || char === "(" || char === "[") {
      const group: Group = { open: i, close: -1, kind: char, entries: new Map(), parts: [] };
      stack.push(group);
      startPart(group, i + 1);
    } else if (CLOSES[char] !== undefined) {
      // An unbalanced bracket (inside a regular expression) closes the nearest group of its kind.
      const at = stack.findLastIndex((group) => group.kind === CLOSES[char]);
      if (at < 0) continue;
      const group = stack[at];
      stack.length = at;
      group.close = i;
      groups.set(group.open, group);
    } else if (char === ",") {
      const group = stack.at(-1);
      if (group) startPart(group, i + 1);
    }
  }
  return groups;
}
