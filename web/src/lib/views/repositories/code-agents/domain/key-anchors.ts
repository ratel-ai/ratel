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
  const code = new Map([...sources].map(([path, text]) => [path, withoutComments(path, text)]));
  const hits = new Map(keys.map((key) => [key.agentKey, hitsOf(key.agentKey, code)]));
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

/** Each file that writes `key` as an exact string literal, with how it writes it. */
function hitsOf(key: string, code: ReadonlyMap<string, string>): Hit[] {
  const quoted = escapeRegExp(key);
  const literal = new RegExp(`(["'\`])${quoted}\\1`, "g");
  // `const JOB = "key"`, a Python `JOB = "key"` at the start of a line, or `name="key"`.
  const assigned = new RegExp(
    `(\\b(?:const|let|var)\\s+[\\w$]+(?:\\s*:[^=;\\n]+)?\\s*|^\\s*[\\w.]+\\s*|[(,]\\s*\\w+)=\\s*(["'\`])${quoted}\\2`,
    "m",
  );
  const property = new RegExp(`[\\w$"']\\s*:\\s*(["'\`])${quoted}\\1`);
  const hits: Hit[] = [];
  for (const [path, text] of code) {
    const count = text.match(literal)?.length ?? 0;
    if (count === 0) continue;
    const strength = assigned.test(text) ? 3 : property.test(text) ? 2 : 1;
    hits.push({ path, strength, count });
  }
  return hits;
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
 * The source with its comments blanked out and its strings kept: `//` and `/* *\/` for
 * TypeScript and JavaScript, `#` for Python. A comment marker inside a string stays.
 */
export function withoutComments(path: string, text: string): string {
  const python = path.endsWith(".py");
  let out = "";
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      out += char;
      if (char === "\\") {
        out += text[i + 1] ?? "";
        i++;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      out += char;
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
    out += char;
  }
  return out;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
