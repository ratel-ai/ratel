import { stem } from "../../links/signals";
import { sharedFolders } from "./paths";

/**
 * Where the code sets each agent key that the project's traces show (no I/O). A key is anchored
 * on the source file that writes it as an exact string literal, outside comments. Each file that
 * writes it scores how it writes it: a declaration (`const JOB = "cluster_intents"`, Python's
 * `JOB = "…"`, `name="triage"`) 3, a property (`feature: "intent_names"`) 2, any other literal 1;
 * plus half a point per folder it shares with the anchors of the keys it calls or that call it (a
 * sub-agent lives near its caller: `workflow_label` set as a property next to its caller's job
 * wins over a settings constant across the app). Then the file that writes it most, then the path.
 */

/** An agent key of the traces, with the keys whose turn its spans sit under. */
export type KeyRelation = { agentKey: string; callers: readonly string[] };

/** The file that sets an agent key. */
export type KeyAnchor = { agentKey: string; path: string };

/** The shortest key the search reads: a shorter one is in too many files to say anything. */
const MIN_KEY_LENGTH = 3;

/** What one folder shared with a related key's anchor weighs, next to how a file writes the key. */
const NEAR_WEIGHT = 0.5;

/**
 * The code just before a string that declares it. TypeScript and JavaScript: `const JOB = ` (a JSX
 * prop `kind="…"` is no declaration). Python: `JOB = ` at the start of a line, or a keyword
 * argument `name=`.
 */
const ASSIGNED_TS = /\b(?:const|let|var)\s+[\w$]+(?:\s*:[^=;\n]+)?\s*=\s*$/;
const ASSIGNED_PY = /((?:^|\n)[ \t]*[\w.]+\s*|[(,]\s*\w+\s*)=\s*$/;
/** The code just before a string that is a property's value: `feature: `. */
const PROPERTY = /[\w$"'`]\s*:\s*$/;

/** How a file writes the key: 3 assigns it, 2 is a property, 1 is any other literal. */
type Hit = { path: string; strength: number; count: number };

/** The keys worth a search: not too short, and not only noise words (`agent`, `app`). */
export function searchableKeys<K extends KeyRelation>(keys: readonly K[]): K[] {
  return keys.filter((key) => key.agentKey.length >= MIN_KEY_LENGTH && stem(key.agentKey) !== "");
}

/** The anchor of each key the sources write, in the keys' order. */
export function findKeyAnchors(
  keys: readonly KeyRelation[],
  sources: ReadonlyMap<string, string>,
): KeyAnchor[] {
  const wanted = new Set(keys.map((key) => key.agentKey));
  const hits = hitsOf(wanted, sources);
  // First pass: each key's best file alone. Second: the nearest to its related keys' first pick.
  const first = new Map<string, string>();
  for (const [key, found] of hits) {
    const best = [...found].sort(byEvidence)[0];
    if (best) first.set(key, best.path);
  }
  const anchors: KeyAnchor[] = [];
  for (const key of keys) {
    const found = hits.get(key.agentKey) ?? [];
    if (found.length === 0) continue;
    const near = relatedOf(key, keys)
      .map((related) => first.get(related))
      .filter((path): path is string => path !== undefined);
    const proximity = (path: string) => Math.max(0, ...near.map((n) => sharedFolders(path, n)));
    const best = [...found].sort(
      (a, b) =>
        b.strength +
          proximity(b.path) * NEAR_WEIGHT -
          (a.strength + proximity(a.path) * NEAR_WEIGHT) || byEvidence(a, b),
    )[0];
    anchors.push({ agentKey: key.agentKey, path: best.path });
  }
  return anchors;
}

/**
 * Each file that writes a wanted key as a whole string, by key, with how it writes it. A key
 * inside a longer string (a fixture's source text, a SQL template) is no hit: only a string
 * whose whole text is the key counts.
 */
function hitsOf(
  wanted: ReadonlySet<string>,
  sources: ReadonlyMap<string, string>,
): Map<string, Hit[]> {
  const out = new Map<string, Hit[]>();
  for (const [path, text] of sources) {
    const { skeleton, strings } = scan(path, text);
    const assigned = path.endsWith(".py") ? ASSIGNED_PY : ASSIGNED_TS;
    const byKey = new Map<string, Hit>();
    for (const string of strings) {
      if (!wanted.has(string.content)) continue;
      const before = skeleton.slice(Math.max(0, string.start - 200), string.start);
      const strength = assigned.test(before) ? 3 : PROPERTY.test(before) ? 2 : 1;
      const hit = byKey.get(string.content) ?? { path, strength, count: 0 };
      hit.strength = Math.max(hit.strength, strength);
      hit.count++;
      byKey.set(string.content, hit);
    }
    for (const [key, hit] of byKey) out.set(key, [...(out.get(key) ?? []), hit]);
  }
  return out;
}

/** The keys that call `key`, and the keys it calls. */
function relatedOf(key: KeyRelation, keys: readonly KeyRelation[]): string[] {
  const callees = keys.filter((other) => other.callers.includes(key.agentKey));
  return [...key.callers, ...callees.map((other) => other.agentKey)].filter(
    (other) => other !== key.agentKey,
  );
}

function byEvidence(a: Hit, b: Hit): number {
  return b.strength - a.strength || b.count - a.count || a.path.localeCompare(b.path);
}

/**
 * A source as code and strings: `skeleton` is the code with comments left out and each string's
 * text blanked (its quotes stay), and `strings` holds each string with where it starts in the
 * skeleton. `//`, `/* *\/` and template strings for TypeScript and JavaScript (a template is one
 * string, with what its `${}` holds), `#` and triple quotes for Python.
 */
export function scan(
  path: string,
  text: string,
): { skeleton: string; strings: { start: number; content: string }[] } {
  const python = path.endsWith(".py");
  let skeleton = "";
  const strings: { start: number; content: string }[] = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' || char === "'" || char === "`") {
      const quote = python && text.startsWith(char.repeat(3), i) ? char.repeat(3) : char;
      let j = i + quote.length;
      let content = "";
      while (j < text.length && !text.startsWith(quote, j)) {
        // A one-line string ends at the line in Python; a stray quote must not eat the file.
        if (text[j] === "\n" && quote.length === 1 && quote !== "`") break;
        if (text[j] === "\\") {
          content += text.slice(j, j + 2);
          j += 2;
        } else {
          content += text[j];
          j++;
        }
      }
      strings.push({ start: skeleton.length, content });
      skeleton += `${quote}${" ".repeat(Math.min(content.length, 1))}${quote}`;
      i = j + quote.length - 1;
      continue;
    }
    const lineComment = python ? char === "#" : char === "/" && text[i + 1] === "/";
    if (lineComment) {
      const end = text.indexOf("\n", i);
      i = (end < 0 ? text.length : end) - 1;
      continue;
    }
    if (!python && char === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    skeleton += char;
  }
  return { skeleton, strings };
}
