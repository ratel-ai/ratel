import type { HallucinationEvidence } from "@/lib/readings/trace-signals/hallucinations/kinds";

/**
 * The rules that read a turn's conversation, where the project sends it: what
 * the person asked, the calls with their arguments and results, and the reply.
 * Pure, and read in memory: the caller drops the text, a finding keeps a kind.
 *
 * Narrow on purpose, like `error-shapes.ts`: each rule compares two things the
 * trace holds and fires only when they disagree.
 *   - wrong_reference: the person named a record and the agent used another of
 *     its kind: one with two characters swapped or one changed
 *     (`near_miss_of_asked`), the reply answers about another record and
 *     never the asked one (`asked_other_id`), or the person named a record by
 *     the name a result lists it under and the call sent another
 *     (`named_other_entity`);
 *   - reply_contradicts_result: the reply states a date that neither the tools
 *     nor the person gave while the tools gave one (`date_differs`), or names a
 *     place other than the one the person asked about that no tool returned
 *     (`entity_differs`).
 * An id in an argument that no message or result gave is not a finding on its
 * own: agents hold ids from their setup, which a trace does not show. It only
 * says whose a missing record was (`suppliedByPerson`).
 */

export interface ContentCall {
  name: string;
  args: unknown;
  /** The result as the model read it; null when none was captured. */
  result: string | null;
}

export interface TurnContent {
  /** The person's message this turn answers: the last one before the calls. */
  ask: string;
  /** Every message of the person the model call carried, oldest first (the ask last). */
  asks: string[];
  calls: ContentCall[];
  reply: string | null;
}

export interface ContentFinding {
  kind: "wrong_reference" | "reply_contradicts_result";
  evidence: HallucinationEvidence;
  /** The call it sits on, in `calls` order; the caller maps it to a step. */
  callIndex: number;
}

/* --- the conversation of a model call ------------------------------------------------ */

interface Block {
  type?: unknown;
  text?: unknown;
  id?: unknown;
  name?: unknown;
  arguments?: unknown;
}

const blocksOf = (content: unknown): Block[] =>
  typeof content === "string"
    ? [{ type: "text", text: content }]
    : Array.isArray(content)
      ? content.filter((block): block is Block => block !== null && typeof block === "object")
      : [];

const textOf = (content: unknown): string =>
  blocksOf(content)
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n")
    .trim();

/**
 * A turn's content from its last model call (`events.payload`): the input
 * messages and the output. Null when neither holds a message.
 */
export function turnContentOf(messages: unknown, output: unknown): TurnContent | null {
  const all = [
    ...(Array.isArray(messages) ? messages : []),
    ...(Array.isArray(output) ? output : []),
  ].filter(
    (message): message is { role?: unknown; content?: unknown; tool_call_id?: unknown } =>
      message !== null && typeof message === "object",
  );
  if (all.length === 0) return null;
  const asks: string[] = [];
  const calls: ContentCall[] = [];
  const byId = new Map<string, ContentCall>();
  let reply: string | null = null;
  for (const message of all) {
    if (message.role === "user") {
      const text = textOf(message.content);
      if (text) asks.push(text);
    } else if (message.role === "assistant") {
      for (const block of blocksOf(message.content)) {
        if (block.type !== "tool_call" || typeof block.name !== "string") continue;
        const call: ContentCall = { name: block.name, args: block.arguments ?? null, result: null };
        calls.push(call);
        if (typeof block.id === "string") byId.set(block.id, call);
      }
      const text = textOf(message.content);
      if (text) reply = text;
    } else if (message.role === "tool") {
      const call =
        typeof message.tool_call_id === "string" ? byId.get(message.tool_call_id) : undefined;
      const result =
        typeof message.content === "string" ? message.content : textOf(message.content) || null;
      if (call) call.result = result;
    }
  }
  return { ask: asks.at(-1) ?? "", asks, calls, reply };
}

/* --- ids ------------------------------------------------------------------------------ */

/** A record number with a letters prefix: `RFI-047`, `PO-26-1286`, `PRJ-2041`. Not a date, not a model name. */
const ID = /\b[A-Za-z]{2,6}-\d{2,}(?:-\d+)*\b/g;

/** The ids a text or a JSON value holds, uppercased, in order, once each. */
export function idsIn(value: unknown): string[] {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return [...new Set((text.match(ID) ?? []).map((id) => id.toUpperCase()))];
}

const prefixOf = (id: string): string => id.slice(0, id.indexOf("-"));

/** Two ids of one kind that differ by one swap of neighbours or one changed character. */
export function nearMiss(a: string, b: string): boolean {
  if (a === b || a.length !== b.length || prefixOf(a) !== prefixOf(b)) return false;
  const diff = [...a].flatMap((char, i) => (char === b[i] ? [] : [i]));
  if (diff.length === 1) return true;
  const [i, j] = diff;
  return diff.length === 2 && i !== undefined && j === i + 1 && a[i] === b[j] && a[j] === b[i];
}

/**
 * Whether the record a call did not find is one the person named: every id it sent is in the
 * person's messages, or its error names an id it sent that the person named ("no RFI-041 on
 * PRJ-2041" after "Any update on RFI-041?"). False when it sent none.
 */
export function suppliedByPerson(content: TurnContent, callIndex: number): boolean {
  const call = content.calls[callIndex];
  if (!call) return false;
  const sent = idsIn(call.args);
  if (sent.length === 0) return false;
  const named = new Set(content.asks.flatMap((ask) => idsIn(ask)));
  if (sent.every((id) => named.has(id))) return true;
  const inError = new Set(idsIn(call.result ?? ""));
  return sent.some((id) => named.has(id) && inError.has(id));
}

const parsed = (text: string | null): unknown => {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** The records a result lists with an id and a name (`{"id": "PRJ-2063", "name": "City Hall Annex"}`), as name → id. */
export function namedRecords(results: readonly (string | null)[]): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (value: unknown) => {
    if (Array.isArray(value)) for (const item of value) walk(item);
    else if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      const id = Object.entries(record).find(
        ([key, v]) => /^id$|_id$|Id$/.test(key) && typeof v === "string" && idsIn(v).length === 1,
      )?.[1] as string | undefined;
      const name = record.name ?? record.title;
      if (id && typeof name === "string" && name.trim().length >= 3)
        out.set(name.trim().toLowerCase(), id.toUpperCase());
      for (const child of Object.values(record)) walk(child);
    }
  };
  for (const result of results) walk(parsed(result));
  return out;
}

/**
 * The person named a record a result lists by name, and a later call sent another record of the
 * same kind and never the named one: "for City Hall Annex" when `list_projects` gave
 * City Hall Annex as PRJ-2063, and the call sent PRJ-2041.
 */
function namedOther(content: TurnContent): ContentFinding | null {
  const names = namedRecords(content.calls.map((call) => call.result));
  const ask = content.ask.toLowerCase();
  const wanted = [...names].filter(([name]) => ask.includes(name)).map(([, id]) => id);
  const want = wanted.length === 1 ? wanted[0] : undefined;
  if (want === undefined) return null;
  const sent = content.calls.map((call) => idsIn(call.args));
  if (sent.some((ids) => ids.includes(want))) return null;
  const index = sent.findIndex((ids) => ids.some((id) => prefixOf(id) === prefixOf(want)));
  return index < 0
    ? null
    : { kind: "wrong_reference", evidence: "named_other_entity", callIndex: index };
}

function wrongReference(content: TurnContent): ContentFinding | null {
  const asked = idsIn(content.ask);
  if (asked.length === 0) return namedOther(content);
  const named = new Set(asked);
  const sent = content.calls.map((call) => idsIn(call.args));
  const used = new Set(sent.flat());
  // An id the person named is theirs to ask about ("That's RFI-027, I meant RFI-072").
  for (const [index, ids] of sent.entries())
    for (const id of ids)
      for (const want of asked)
        if (!named.has(id) && !used.has(want) && nearMiss(want, id))
          return { kind: "wrong_reference", evidence: "near_miss_of_asked", callIndex: index };
  // The reply answers about another record of the asked kind, and never names the asked one.
  if (!content.reply) return null;
  const said = idsIn(content.reply);
  const seen = new Set([...used, ...content.calls.flatMap((call) => idsIn(call.result))]);
  for (const want of asked) {
    if (seen.has(want) || said.includes(want)) continue;
    const other = said.find((id) => prefixOf(id) === prefixOf(want) && id !== want);
    if (!other) continue;
    const from = content.calls.findIndex((call) => idsIn(call.result).includes(other));
    return {
      kind: "wrong_reference",
      evidence: "asked_other_id",
      callIndex: from >= 0 ? from : content.calls.length - 1,
    };
  }
  return null;
}

/* --- the reply against the tools ----------------------------------------------------- */

/** A day of the month as written: "the 21st", "on 3rd". */
const ORDINAL_DAY = /\b(\d{1,2})(?:st|nd|rd|th)\b/gi;
const WEEKDAY = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi;

const all = (pattern: RegExp, text: string): string[] =>
  [...text.matchAll(pattern)].map((match) => (match[1] ?? match[0]).toLowerCase());

/**
 * A reply date the tools returned another of: a date of the same form in a result, and the
 * reply's in no result and no message. A date with no tool date to compare to may be advice
 * ("send it by Thursday") and is not read. Gives the date said, and the last call that returned one
 * of that form with it (the turn's later calls may be about something else), or null.
 */
export function dateMismatch(
  content: TurnContent,
): { said: string; returned: string; callIndex: number } | null {
  const reply = content.reply ?? "";
  const messages = content.asks.join("\n");
  const results = content.calls.map((call) => call.result ?? "").join("\n");
  for (const pattern of [ORDINAL_DAY, WEEKDAY]) {
    const returned = new Set(all(pattern, results));
    if (returned.size === 0) continue;
    const given = new Set([...returned, ...all(pattern, messages)]);
    const said = [...reply.matchAll(pattern)].find(
      (match) => !given.has((match[1] ?? match[0]).toLowerCase()),
    );
    if (!said) continue;
    const callIndex = content.calls.findLastIndex(
      (call) => all(pattern, call.result ?? "").length > 0,
    );
    const from = [...(content.calls[callIndex]?.result ?? "").matchAll(pattern)].at(-1);
    return { said: said[0], returned: from?.[0] ?? "", callIndex };
  }
  return null;
}

/** A place or a record named after "at", "for", "on" or "in": up to four capitalised words. */
const NAMED = /\b(?:at|for|on|in)\s+((?:[A-Z][\w'&.-]*)(?:\s+[A-Z][\w'&.-]*){0,3})/g;
const NOT_A_NAME = new Set([
  "I",
  "The",
  "This",
  "That",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
]);

const namesIn = (text: string): string[] =>
  [...text.matchAll(NAMED)]
    .map((match) => match[1]!.replace(/[.,;:!?]+$/, ""))
    .filter((name) => !NOT_A_NAME.has(name.split(/\s+/)[0]!) && !/\d/.test(name));

/**
 * The reply names a place or a record that no message and no result names, and not the one the
 * person named. Gives the last call that returned the named one, else the turn's last call; null
 * when the reply is fine.
 */
function entityDiffers(content: TurnContent, results: string): number | null {
  const reply = content.reply ?? "";
  const asked = namesIn(content.ask);
  if (asked.length === 0) return null;
  const lower = reply.toLowerCase();
  if (asked.some((name) => lower.includes(name.toLowerCase()))) return null;
  const known = `${content.asks.join("\n")}\n${results}`.toLowerCase();
  if (!namesIn(reply).some((name) => !known.includes(name.toLowerCase()))) return null;
  const from = content.calls.findLastIndex((call) => {
    const result = (call.result ?? "").toLowerCase();
    return asked.some((name) => result.includes(name.toLowerCase()));
  });
  return from >= 0 ? from : content.calls.length - 1;
}

function replyContradicts(content: TurnContent): ContentFinding | null {
  if (!content.reply || content.calls.length === 0) return null;
  const results = content.calls.map((call) => call.result ?? "").join("\n");
  const date = dateMismatch(content);
  if (date)
    return {
      kind: "reply_contradicts_result",
      evidence: "date_differs",
      callIndex: date.callIndex,
    };
  const entity = entityDiffers(content, results);
  if (entity !== null)
    return { kind: "reply_contradicts_result", evidence: "entity_differs", callIndex: entity };
  return null;
}

/** The content findings of one turn: at most one of each kind. */
export function contentFindings(content: TurnContent): ContentFinding[] {
  return [wrongReference(content), replyContradicts(content)].filter(
    (finding): finding is ContentFinding => finding !== null,
  );
}
