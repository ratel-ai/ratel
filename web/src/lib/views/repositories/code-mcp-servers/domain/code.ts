/**
 * A source file as the rules of the MCP servers read it (no I/O): its code with comments left out,
 * strings and regular expressions blanked and each run of spaces cut to one, then each string by
 * where it starts, and the bracket groups with their named parts. A rule matches the code, so a
 * server in a comment or in a string is never one.
 *
 * It runs in the worker on code that nobody checked, so every step is linear in the file: one pass
 * reads the characters, one the ends of the regular expressions (at the first slash that can open
 * one), one the brackets, and no rule may look further than {@link REACH}.
 * The agents have a reader of their own (`key-anchors.ts`): a change here changes no agent.
 */

/** How far a rule looks around the place it matched. */
export const REACH = 2_000;
/** A longer word is generated code: it is cut, so that no rule reads it again and again. */
const MAX_WORD = 200;
/** A longer regular expression is none: real ones are short. */
const MAX_REGEX = 500;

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
  /** Where each string starts. */
  strings: ReadonlyMap<number, string>;
  /** The whole string that starts at an offset; null for no string, or one with `${…}` in it. */
  stringAt(at: number): string | null;
};

/** Where the regular expression that starts at an offset ends; -1 for no end on its line or in reach. */
type RegexEnd = (from: number) => number;

type Lexed = { skeleton: string; strings: Map<number, string> };

const PROPERTY = /\s?(?:async )?(?:(["'])\s?\1|([A-Za-z_$][\w$]*)) ?(:|\(|,|\}|$)/y;
const KEYWORD = /\s?([A-Za-z_]\w*) ?=(?!=) ?/y;
const CLOSES: Readonly<Record<string, "{" | "(" | "[">> = { "}": "{", ")": "(", "]": "[" };

export function readCode(path: string, text: string): Code {
  const python = path.endsWith(".py");
  const { skeleton, strings } = python ? lexPython(text) : lexTypeScript(text);
  return {
    python,
    skeleton,
    groups: groupsOf(skeleton, python, strings),
    strings,
    stringAt(at) {
      const content = strings.get(at);
      if (content === undefined) return null;
      return skeleton[at] === "`" && content.includes("${") ? null : content;
    },
  };
}

/** The offset of the first character at or after `at` that is no space. */
export function skipSpace(skeleton: string, at: number): number {
  let i = at;
  while (i < skeleton.length && isSpace(skeleton[i])) i++;
  return i;
}

/** The name (`server`, `self.mcp`) that ends just before `at`, and where it starts; "" for none. */
export function nameBefore(skeleton: string, at: number): { name: string; start: number } {
  let end = at;
  while (end > 0 && isSpace(skeleton[end - 1])) end--;
  let start = end;
  while (start > 0 && end - start < MAX_WORD && /[\w$.]/.test(skeleton[start - 1])) start--;
  return { name: skeleton.slice(start, end), start };
}

// — Characters ———————————————————————————————————————————————————————————————————

/** Collects the skeleton: one space for a run of spaces, one line break for a run that has one. */
function skeletonBuilder(): Lexed & {
  code(char: string): void;
  string(quote: string, content: string): void;
  /** The last character that is no space; both of `++` and `--`. */
  last(): string;
  /** The word that ends the skeleton, spaces after it left out. */
  lastWord(): string;
  end(): Lexed;
} {
  const parts: string[] = [];
  const strings = new Map<number, string>();
  let length = 0;
  let space: "" | " " | "\n" = "";
  let word = "";
  let last = "";
  const push = (text: string) => {
    parts.push(text);
    length += text.length;
  };
  const flush = () => {
    if (space && length > 0) push(space);
    space = "";
  };
  return {
    skeleton: "",
    strings,
    code(char) {
      if (isSpace(char)) {
        if (char === "\n") space = "\n";
        else space ||= " ";
        return;
      }
      const wordChar = /[\w$]/.test(char);
      if (space || !wordChar) word = "";
      last = (char === "+" || char === "-") && last === char && !space ? char + char : char;
      flush();
      if (wordChar) {
        if (word.length >= MAX_WORD) return;
        word += char;
      }
      push(char);
    },
    string(quote, content) {
      flush();
      strings.set(length, content);
      push(content ? `${quote} ${quote}` : `${quote}${quote}`);
      last = quote[0];
      word = "";
    },
    last: () => last,
    lastWord: () => word,
    end: () => ({ skeleton: parts.join(""), strings }),
  };
}

function lexPython(text: string): Lexed {
  const out = skeletonBuilder();
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "#") {
      i = lineEnd(text, i) - 1;
    } else if (char === '"' || char === "'") {
      const quote = text.startsWith(char.repeat(3), i) ? char.repeat(3) : char;
      const end = stringEnd(text, i + quote.length, quote);
      out.string(quote, text.slice(i + quote.length, end));
      i = text.startsWith(quote, end) ? end + quote.length - 1 : end - 1;
    } else out.code(char);
  }
  return out.end();
}

function lexTypeScript(text: string): Lexed {
  const out = skeletonBuilder();
  const regexEnd = regexEndsOf(text);
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' || char === "'") {
      const end = stringEnd(text, i + 1, char);
      out.string(char, text.slice(i + 1, end));
      i = text[end] === char ? end : end - 1;
    } else if (char === "`") {
      const end = templateEnd(text, i + 1, regexEnd);
      out.string(char, text.slice(i + 1, end));
      i = end;
    } else if (char === "/" && text[i + 1] === "/") {
      i = lineEnd(text, i) - 1;
    } else if (char === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
      out.code(" ");
    } else if (char === "/" && opensRegex(out.last(), out.lastWord())) {
      const end = regexEnd(i + 1);
      // No end on the line: a division, or the slash of a JSX tag.
      if (end < 0) out.code(char);
      else {
        out.string("/", "");
        i = end;
      }
    } else out.code(char);
  }
  return out.end();
}

/** Where a string ends: at its quote, or, for a one-line string, at the end of the line. */
function stringEnd(text: string, from: number, quote: string): number {
  for (let i = from; i < text.length; i++) {
    const char = text[i];
    if (char === "\\") i++;
    else if (char === "\n" && quote.length === 1) return i;
    else if (char === quote[0] && text.startsWith(quote, i)) return i;
  }
  return text.length;
}

/**
 * In the code of a template, the last character of the comment or regular expression that a slash
 * opens; the slash itself when it divides.
 */
function slashEnd(text: string, at: number, regexEnd: RegexEnd): number {
  if (text[at + 1] === "/") return lineEnd(text, at) - 1;
  if (text[at + 1] === "*") {
    const end = text.indexOf("*/", at + 2);
    return end < 0 ? text.length : end + 1;
  }
  const before = text.slice(Math.max(0, at - 50), at).trimEnd();
  const last = /(\+\+|--)$/.exec(before)?.[1] ?? before.slice(-1);
  if (!opensRegex(last, /[\w$]*$/.exec(before)?.[0] ?? "")) return at;
  const end = regexEnd(at + 1);
  return end < 0 ? at : end;
}

/** Where a template ends: `${…}` can hold strings, regular expressions and more templates. */
function templateEnd(text: string, from: number, regexEnd: RegexEnd): number {
  /** What is open, innermost last: a template, or the braces of a `${…}`. */
  const open: ("`" | "{")[] = ["`"];
  for (let i = from; i < text.length; i++) {
    const char = text[i];
    if (char === "\\") i++;
    else if (open.at(-1) === "`") {
      if (char === "`") {
        open.pop();
        if (open.length === 0) return i;
      } else if (char === "$" && text[i + 1] === "{") {
        open.push("{");
        i++;
      }
    } else if (char === "/") i = slashEnd(text, i, regexEnd);
    else if (char === "`") open.push("`");
    else if (char === "{") open.push("{");
    else if (char === "}") open.pop();
    else if (char === '"' || char === "'") {
      const end = stringEnd(text, i + 1, char);
      i = text[end] === char ? end : end - 1;
    }
  }
  return text.length;
}

/** The words after which a slash opens a regular expression. */
const BEFORE_REGEX = new Set(["return", "typeof", "case", "in", "of", "do", "else", "void"]);

/** Whether a slash after this code opens a regular expression, and does not divide or close a tag. */
function opensRegex(last: string, word: string): boolean {
  return last === "" || "(,=:[!&|?{;+-*%~^>".includes(last) || BEFORE_REGEX.has(word);
}

/**
 * Finds the ends of the regular expressions of a text. The first call reads the text once, from its
 * end, and keeps the end for each offset: a line of slashes with no end is not read for each slash.
 */
function regexEndsOf(text: string): RegexEnd {
  let ends: Int32Array | undefined;
  return (from) => {
    ends ??= readRegexEnds(text);
    const end = ends[2 * from];
    return end < from + MAX_REGEX ? end : -1;
  };
}

/** The end for each offset, or -1: at `2 * offset` outside a `[…]` class, and one later inside it. */
function readRegexEnds(text: string): Int32Array {
  // Two more offsets: a backslash skips the character after it, also at the end of the text.
  const ends = new Int32Array(2 * (text.length + 2)).fill(-1);
  for (let i = text.length - 1; i >= 0; i--) {
    const char = text[i];
    if (char === "\n") continue;
    const next = 2 * (char === "\\" ? i + 2 : i + 1);
    const inClass = ends[char === "]" ? next : next + 1];
    ends[2 * i] = char === "/" ? i : char === "[" ? inClass : ends[next];
    ends[2 * i + 1] = inClass;
  }
  return ends;
}

function lineEnd(text: string, from: number): number {
  const end = text.indexOf("\n", from);
  return end < 0 ? text.length : end;
}

function isSpace(char: string): boolean {
  return char === " " || char === "\n" || char === "\t" || char === "\r" || char === "\u00a0";
}

// — Brackets ————————————————————————————————————————————————————————————————————

function groupsOf(
  skeleton: string,
  python: boolean,
  strings: ReadonlyMap<number, string>,
): Map<number, Group> {
  const groups = new Map<number, Group>();
  const stack: Group[] = [];
  const depth = { "{": 0, "(": 0, "[": 0 };
  const startPart = (group: Group, from: number) => {
    const at = skipSpace(skeleton, from);
    if (CLOSES[skeleton[at]] !== undefined || at >= skeleton.length) return;
    group.parts.push(at);
    if (group.kind === "{") {
      PROPERTY.lastIndex = from;
      const match = PROPERTY.exec(skeleton);
      const key = match ? (match[2] ?? strings.get(at)) : null;
      if (!match || !key) return;
      // A shorthand (`description,`) and a method (`execute(…)`) name themselves.
      group.entries.set(key, match[3] === ":" ? skipSpace(skeleton, PROPERTY.lastIndex) : at);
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
      depth[char]++;
      startPart(group, i + 1);
    } else if (CLOSES[char] !== undefined) {
      const kind = CLOSES[char];
      // An unbalanced bracket closes the nearest group of its kind, and drops those inside it.
      if (depth[kind] === 0) continue;
      for (let group = stack.pop(); group; group = stack.pop()) {
        depth[group.kind]--;
        if (group.kind !== kind) continue;
        group.close = i;
        groups.set(group.open, group);
        break;
      }
    } else if (char === ",") {
      const group = stack.at(-1);
      if (group) startPart(group, i + 1);
    }
  }
  return groups;
}
