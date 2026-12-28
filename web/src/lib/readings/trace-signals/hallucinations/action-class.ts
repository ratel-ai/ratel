/**
 * What kind of thing a tool does, read from its name: the first known verb
 * among its words, the tool's own part of the name first. Pure. A name with no known verb has no class, and a rule
 * that compares classes never fires on it.
 */

export type ActionClass = "read" | "create" | "change" | "remove";

const VERBS: ReadonlyArray<[ActionClass, readonly string[]]> = [
  [
    "read",
    [
      "get",
      "list",
      "find",
      "search",
      "lookup",
      "filter",
      "query",
      "check",
      "read",
      "fetch",
      "show",
      "view",
      "count",
      "describe",
      "retrieve",
      "load",
    ],
  ],
  [
    "create",
    [
      "create",
      "add",
      "post",
      "send",
      "new",
      "insert",
      "make",
      "generate",
      "upload",
      "notify",
      "invite",
      "publish",
      "write",
    ],
  ],
  [
    "change",
    [
      "update",
      "set",
      "edit",
      "modify",
      "change",
      "patch",
      "move",
      "rename",
      "assign",
      "link",
      "mark",
      "sync",
      "merge",
      "restore",
      "complete",
      "close",
      "reopen",
      "manage",
    ],
  ],
  ["remove", ["delete", "remove", "archive", "unlink", "cancel", "revoke", "clear", "drop"]],
];
const CLASS_OF = new Map(
  VERBS.flatMap(([actionClass, verbs]) => verbs.map((verb) => [verb, actionClass] as const)),
);

/**
 * Verbs that ask for the same thing in other words. A verb in no group does a job of its own: a
 * count is no list, a check no record, and what is sent, published or closed is more than changed.
 */
const SAME_VERBS: ReadonlyArray<ReadonlySet<string>> = [
  new Set([
    ...["get", "list", "find", "search", "lookup", "filter", "query", "read", "fetch"],
    ...["show", "view", "describe", "retrieve", "load"],
  ]),
  new Set(["create", "add", "new", "insert", "make"]),
  new Set(["update", "set", "edit", "modify", "change", "patch"]),
  new Set(["delete", "remove", "drop"]),
];

/** Tools that probe by criteria: finding nothing is an answer, not a wrong reference. */
const PROBES: ReadonlySet<string> = new Set(["search", "list", "filter", "find", "query", "count"]);

/**
 * A tool id as it is compared: without a namespace prefix (`server__tool`,
 * `server.tool`, `server/tool`, `skill:id`), lowercased.
 */
export function toolName(id: string): string {
  const last =
    id
      .split(/__|[./:]/)
      .filter(Boolean)
      .at(-1) ?? id;
  return last.trim().toLowerCase();
}

/** One part of a name as words: `getHTTPStatus` → get, http, status. */
const wordsOf = (part: string): string[] =>
  part
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/**
 * The first known verb of a name, looking at the tool's own part first and
 * then the namespace parts from the nearest: `create.issue` is a create, and
 * `notify__list_users` a read, not a notify.
 */
const firstVerb = (id: string): string | null => {
  const parts = id.split(/__|[./:]/).filter(Boolean);
  for (const part of parts.reverse()) {
    const verb = wordsOf(part).find((word) => CLASS_OF.has(word));
    if (verb) return verb;
  }
  return null;
};

export function actionClassOf(id: string): ActionClass | null {
  const verb = firstVerb(id);
  return verb === null ? null : (CLASS_OF.get(verb) ?? null);
}

/** A tool that searches, lists or filters. */
export function isProbe(id: string): boolean {
  const verb = firstVerb(id);
  return verb !== null && PROBES.has(verb);
}

/** What a tool works on: the words of its own name that are no verb and no version, a plural as its singular. */
export const nounsOf = (id: string): string[] =>
  wordsOf(toolName(id.replace(/([a-z0-9])([A-Z])/g, "$1_$2")))
    .filter((word) => !CLASS_OF.has(word) && !/^v\d+$/.test(word))
    .map((word) => (word.length > 3 ? word.replace(/s$/, "") : word));

/** Whether the names ask for the same thing to be done, whatever it is done to. */
function sameVerb(a: string, b: string): boolean {
  const [one, other] = [firstVerb(a), firstVerb(b)];
  if (one === null || other === null) return false;
  return one === other || SAME_VERBS.some((verbs) => verbs.has(one) && verbs.has(other));
}

/**
 * Whether two names are the same tool in other words: the same thing done to the same things
 * (`get_customer` and `find_customer`). A list and a count, or all tasks and the blocked ones, are not.
 * Null when it cannot be told: a name with no known verb does not say what it does.
 */
export function sameJob(a: string, b: string): boolean | null {
  const [one, other] = [new Set(nounsOf(a)), new Set(nounsOf(b))];
  const sameThings =
    one.size > 0 && one.size === other.size && [...one].every((noun) => other.has(noun));
  const [verb, otherVerb] = [firstVerb(a), firstVerb(b)];
  // The same words with no verb in either ("weather", "weather_v2") are one tool.
  if (verb === null && otherVerb === null && sameThings) return true;
  if (verb === null || otherVerb === null) return null;
  return sameThings && sameVerb(a, b);
}

interface Candidate {
  nouns: string[];
  calls: number;
  exactVerb: boolean;
}

/**
 * The real tool a wrong name most likely meant: one that does the same kind of thing to the same
 * things (`create_comment` → `add_comment`, `get_file` → `get_file_content`), one with the same
 * verb first, then the fewest other words, then the most used. Null when none does, or when two fit as well.
 */
export function closestTool(
  asked: string,
  tools: ReadonlyArray<{ name: string; calls: number }>,
): string | null {
  const wanted = nounsOf(asked);
  if (wanted.length === 0) return null;
  const verb = firstVerb(asked);
  const order = (a: Candidate, b: Candidate) =>
    Number(b.exactVerb) - Number(a.exactVerb) ||
    a.nouns.length - b.nouns.length ||
    b.calls - a.calls;
  const [best, second] = tools
    .filter(({ name }) => toolName(name) !== toolName(asked) && sameVerb(name, asked))
    .map((tool) => ({
      ...tool,
      nouns: nounsOf(tool.name),
      exactVerb: firstVerb(tool.name) === verb,
    }))
    .filter(({ nouns }) => wanted.every((noun) => nouns.includes(noun)))
    .sort(order);
  return !best || (second && order(best, second) === 0) ? null : best.name;
}
