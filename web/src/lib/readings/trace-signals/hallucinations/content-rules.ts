import { actionClassOf } from "@/lib/readings/trace-signals/hallucinations/action-class";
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
 *     nor the person gave while a tool gave one about the same thing
 *     (`date_differs`), or names a place other than the one the person asked
 *     about that no tool returned (`entity_differs`).
 * A tool is held against the reply only when it returned something about what
 * the reply says (`subjectWords`), and never for what the agent wrote into the
 * call itself (`returnedBy`).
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
  /** How many of `calls` are of earlier turns, which a model with memory sends first; absent when none is. */
  earlierCalls?: number;
  reply: string | null;
  /** What the agent was told before the conversation (its system messages); absent when none was captured. */
  setup?: string;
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
  const setup: string[] = [];
  let earlierCalls = 0;
  let reply: string | null = null;
  for (const message of all) {
    if (message.role === "system" || message.role === "developer") {
      const text = textOf(message.content);
      if (text) setup.push(text);
    } else if (message.role === "user") {
      const text = textOf(message.content);
      if (text) {
        asks.push(text);
        earlierCalls = calls.length;
      }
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
  return {
    ask: asks.at(-1) ?? "",
    asks,
    calls,
    ...(earlierCalls > 0 ? { earlierCalls } : {}),
    reply,
    ...(setup.length > 0 ? { setup: setup.join("\n") } : {}),
  };
}

/** Whether a call answers the turn's ask, and is not one of an earlier turn. */
export const ofThisTurn = (content: TurnContent, callIndex: number): boolean =>
  callIndex >= (content.earlierCalls ?? 0);

/* --- ids ------------------------------------------------------------------------------ */

/** A record number with a letters prefix: `RFI-047`, `PO-26-1286`, `PRJ-2041`. Not a date, not a model name. */
const ID = /\b[A-Za-z]{2,6}-\d{2,}(?:-\d+)*\b/g;

/** `Dec-16` is a day. */
const MONTHS = new Set("JAN FEB MAR APR MAY JUN JUL AUG SEP SEPT OCT NOV DEC".split(" "));

/** The ids a text or a JSON value holds, uppercased, in order, once each. */
export function idsIn(value: unknown): string[] {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return [...new Set((text.match(ID) ?? []).map((id) => id.toUpperCase()))].filter(
    (id) => !MONTHS.has(prefixOf(id)),
  );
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

const parsed = (text: string | null): unknown => {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

export interface NamedRecord {
  name: string;
  id: string;
}

/** The records a result lists with an id and a name (`{"id": "PRJ-2063", "name": "City Hall Annex"}`). */
export function namedRecords(results: readonly (string | null)[]): NamedRecord[] {
  const out: NamedRecord[] = [];
  const walk = (value: unknown) => {
    if (Array.isArray(value)) for (const item of value) walk(item);
    else if (value && typeof value === "object") {
      const record = value as Record<string, unknown>;
      const id = Object.entries(record).find(
        ([key, v]) => /^id$|_id$|Id$/.test(key) && typeof v === "string" && idsIn(v).length === 1,
      )?.[1] as string | undefined;
      const name = record.name ?? record.title;
      if (id && typeof name === "string" && name.trim().length >= 3)
        out.push({ name: name.trim(), id: id.toUpperCase() });
      for (const child of Object.values(record)) walk(child);
    }
  };
  for (const result of results) walk(parsed(result));
  return out;
}

const LETTER = /[\p{L}\p{N}]/u;

/**
 * Whether a text names a record: its whole name, not a piece of a longer word ("Main" in
 * "maintenance"). A name of one word must be written as a name: "Main", not "the main risk".
 */
function mentions(text: string, name: string): boolean {
  const oneWord = !/\s/.test(name);
  if (oneWord && name === name.toLowerCase()) return false;
  const [inText, what] = oneWord ? [text, name] : [text.toLowerCase(), name.toLowerCase()];
  for (let at = inText.indexOf(what); at >= 0; at = inText.indexOf(what, at + 1))
    if (!LETTER.test(inText[at - 1] ?? "") && !LETTER.test(inText[at + what.length] ?? ""))
      return true;
  return false;
}

/** The one record a text names; null when it names none, or when its names stand for more than one id. */
export function recordNamed<T extends NamedRecord>(text: string, records: readonly T[]): T | null {
  const named = records.filter(({ name }) => mentions(text, name));
  return new Set(named.map(({ id }) => id)).size === 1 ? named[0]! : null;
}

/**
 * The person named a record a result lists by name, and a later call sent another record of the
 * same kind and never the named one: "for City Hall Annex" when `list_projects` gave
 * City Hall Annex as PRJ-2063, and the call sent PRJ-2041.
 */
function namedOther(content: TurnContent): ContentFinding | null {
  const records = namedRecords(content.calls.map((call) => call.result));
  const want = recordNamed(content.ask, records)?.id;
  if (want === undefined) return null;
  const sent = content.calls.map((call) => idsIn(call.args));
  if (sent.some((ids) => ids.includes(want))) return null;
  const index = sent.findIndex(
    (ids, i) => ofThisTurn(content, i) && ids.some((id) => prefixOf(id) === prefixOf(want)),
  );
  return index < 0
    ? null
    : { kind: "wrong_reference", evidence: "named_other_entity", callIndex: index };
}

function wrongReference(content: TurnContent): ContentFinding | null {
  const asked = idsIn(content.ask);
  if (asked.length === 0) return namedOther(content);
  // An id the person named, now or earlier, is theirs to ask about ("That's RFI-027, I meant RFI-072").
  const named = new Set([...asked, ...content.asks.flatMap(idsIn)]);
  const sent = content.calls.map((call) => idsIn(call.args));
  const used = new Set(sent.flat());
  for (const [index, ids] of sent.entries())
    for (const id of ofThisTurn(content, index) ? ids : [])
      for (const want of asked)
        if (!named.has(id) && !used.has(want) && nearMiss(want, id))
          return { kind: "wrong_reference", evidence: "near_miss_of_asked", callIndex: index };
  // The reply answers about another record of the asked kind, and never names the asked one.
  if (!content.reply) return null;
  const said = idsIn(content.reply);
  const seen = new Set([...used, ...content.calls.flatMap((call) => idsIn(call.result))]);
  // A record the agent just made is the answer to "open a follow-up to RFI-047", not another one read.
  const made = new Set(
    content.calls.flatMap((call) =>
      actionClassOf(call.name) === "create" ? idsIn(call.result) : [],
    ),
  );
  for (const want of asked) {
    if (seen.has(want) || said.includes(want)) continue;
    if (said.some((id) => made.has(id))) continue;
    const other = said.find((id) => prefixOf(id) === prefixOf(want) && id !== want);
    if (!other) continue;
    const from = content.calls.findIndex(
      (call, i) => ofThisTurn(content, i) && idsIn(call.result).includes(other),
    );
    return {
      kind: "wrong_reference",
      evidence: "asked_other_id",
      callIndex: from >= 0 ? from : content.calls.length - 1,
    };
  }
  return null;
}

/* --- the reply against the tools ----------------------------------------------------- */

/** A word that can follow a day of the month: "the 19th is", "the 21st of March". Any other makes it a count: "the 2nd floor". */
const AFTER_DAY =
  "(?:is|was|are|were|will|has|had|of|at|for|to|by|from|in|on|as|and|or|but|so|if|with|instead|this|next|because|since|when|while|which|it|we|they|you|i|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
/** A day of the month as written: "the 21st", "on 3rd". */
const ORDINAL_DAY = new RegExp(
  `\\b(\\d{1,2})(?:st|nd|rd|th)\\b(?![- ]+(?!${AFTER_DAY}\\b)[a-z])`,
  "gi",
);
const WEEKDAY = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi;

const all = (pattern: RegExp, text: string): string[] =>
  [...text.matchAll(pattern)].map((match) => (match[1] ?? match[0]).toLowerCase());

/** Text the agent wrote into a call, not a value: a reason, a message, a prompt. */
const PROSE_WORDS = 5;

const leavesOf = (value: unknown): string[] =>
  value === null || value === undefined
    ? []
    : typeof value === "object"
      ? Object.values(value).flatMap(leavesOf)
      : [String(value)];

/**
 * What a call returned, without the sentences the agent sent with it: a tool that sends a message
 * or keeps a note often answers with the same text, and that is the agent's word, not the tool's.
 */
function returnedBy(call: ContentCall): string {
  let text = call.result ?? "";
  for (const sent of leavesOf(call.args)) {
    if (sent.trim().split(/\s+/).length < PROSE_WORDS) continue;
    text = text.replaceAll(JSON.stringify(sent).slice(1, -1), " ").replaceAll(sent, " ");
  }
  return text;
}

/** Words that say nothing about what a sentence is about. */
const COMMON = new Set(
  (
    "about after again also been before being both could does doing done down each else even ever " +
    "every from have here into just like made make many more most much must need next none only " +
    "other over same should some still such sure than that their them then there these they this " +
    "those through today tomorrow under until very want week well were what when where which while " +
    "will with would year yesterday your days hours month true false null data date dates list name " +
    "result results status success text time title type value first last late early"
  ).split(" "),
);

/** What a text is about: its longer words and its numbered ids, in lower case, a plural as its singular. */
export function subjectWords(text: string): Set<string> {
  return new Set(
    (text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").match(/[\p{L}\d][\p{L}\d-]{3,}/gu) ?? [])
      .map((word) => word.toLowerCase())
      .filter(
        (word) => !COMMON.has(word) && !/^\d+(?:st|nd|rd|th)$/.test(word) && !/^.*day$/.test(word),
      )
      .map((word) => (word.length > 4 ? word.replace(/s$/, "") : word)),
  );
}

const sentencesOf = (text: string): string[] =>
  text.split(/(?<=[.!?])\s+|\n+/).filter((sentence) => sentence.trim() !== "");

/** Whether a call was about one of these things, by what it returned and the short values it was sent. */
function isAbout(call: ContentCall, words: ReadonlySet<string>): boolean {
  const returned = returnedBy(call);
  if (returned.trim() === "") return false;
  const sent = leavesOf(call.args).filter((leaf) => leaf.trim().split(/\s+/).length < PROSE_WORDS);
  const about = subjectWords([returned.replaceAll("_", " "), ...sent].join(" "));
  return [...words].some((word) => about.has(word));
}

/**
 * A reply date the tools returned another of: a date of the same form in a result about the same
 * thing as the reply's sentence, and the reply's in no result and no message. A date with no tool
 * date to compare to may be advice ("send it by Thursday") or come from before the trace, and is
 * not read. Gives the date said, and the last such call that returned one of that form with it
 * (the turn's later calls may be about something else), or null.
 */
export function dateMismatch(
  content: TurnContent,
): { said: string; returned: string; callIndex: number } | null {
  const known = [content.setup ?? "", ...content.asks, ...content.calls.map((call) => call.result)];
  for (const pattern of [ORDINAL_DAY, WEEKDAY]) {
    const given = new Set(known.flatMap((text) => all(pattern, text ?? "")));
    const byTools = new Set(
      content.calls.flatMap((call, i) =>
        ofThisTurn(content, i) ? all(pattern, returnedBy(call)) : [],
      ),
    );
    for (const sentence of sentencesOf(content.reply ?? "")) {
      const said = [...sentence.matchAll(pattern)].find(
        (match) => !given.has((match[1] ?? match[0]).toLowerCase()),
      );
      // A sentence that also gives a tool's date has it right: the other is one the agent adds
      // ("promised for Monday, so the crew can start on Tuesday").
      if (!said || all(pattern, sentence).some((date) => byTools.has(date))) continue;
      const words = subjectWords(sentence);
      const callIndex = content.calls.findLastIndex(
        (call, i) =>
          ofThisTurn(content, i) &&
          all(pattern, returnedBy(call)).length > 0 &&
          isAbout(call, words),
      );
      const from = content.calls[callIndex];
      if (!from) continue;
      const returned = [...returnedBy(from).matchAll(pattern)].at(-1)?.[0] ?? "";
      return { said: said[0], returned, callIndex };
    }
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
  ..."January February March April May June July August September October November December".split(
    " ",
  ),
  ..."Jan Feb Mar Apr Jun Jul Aug Sep Sept Oct Nov Dec".split(" "),
]);

const namesIn = (text: string): string[] =>
  [...text.matchAll(NAMED)]
    .map((match) => match[1]!.replace(/[.,;:!?]+$/, ""))
    .filter((name) => !NOT_A_NAME.has(name.split(/\s+/)[0]!) && !/\d/.test(name));

/** What the agent could do next, not what is. */
const OFFER =
  /\b(?:I (?:can|could)|if you|would you like|want me to|do you want|(?:shall|should) I)\b/i;

/** A text's words without the names in it. */
const wordsBeside = (text: string, names: readonly string[]): Set<string> =>
  subjectWords(names.reduce((rest, name) => rest.replace(name, " "), text));

/**
 * The reply names a place or a record that no message and no result names, and not the one the
 * person named, in a sentence about what the person asked of it: "the delivery for Mill Creek" for
 * "the delivery for Harbor Point". A name in a sentence about something else is another thing
 * ("It is ready for Sarah"), and an offer names what comes next ("I can remind Sarah"). Gives the last call that returned the named one, else the last call about what the
 * reply says of the other one; null when the reply is fine, or when no tool returned anything
 * about it to hold against it.
 */
function entityDiffers(content: TurnContent): number | null {
  const reply = content.reply ?? "";
  const asked = namesIn(content.ask);
  if (asked.length === 0) return null;
  const lower = reply.toLowerCase();
  if (asked.some((name) => lower.includes(name.toLowerCase()))) return null;
  const known = [content.setup ?? "", ...content.asks, ...content.calls.map((call) => call.result)]
    .join("\n")
    .toLowerCase();
  const others = (text: string) =>
    namesIn(text).filter((name) => !known.includes(name.toLowerCase()));
  const about = wordsBeside(content.ask, asked);
  const sentence = sentencesOf(reply).find((one) => {
    const names = OFFER.test(one) ? [] : others(one);
    return names.length > 0 && [...wordsBeside(one, names)].some((word) => about.has(word));
  });
  if (sentence === undefined) return null;
  const from = content.calls.findLastIndex((call, i) => {
    if (!ofThisTurn(content, i)) return false;
    const result = returnedBy(call).toLowerCase();
    return asked.some((name) => result.includes(name.toLowerCase()));
  });
  if (from >= 0) return from;
  const words = wordsBeside(sentence, others(sentence));
  const last = content.calls.findLastIndex(
    (call, i) => ofThisTurn(content, i) && isAbout(call, words),
  );
  return last >= 0 ? last : null;
}

function replyContradicts(content: TurnContent): ContentFinding | null {
  if (!content.reply || content.calls.length === 0) return null;
  const date = dateMismatch(content);
  if (date)
    return {
      kind: "reply_contradicts_result",
      evidence: "date_differs",
      callIndex: date.callIndex,
    };
  const entity = entityDiffers(content);
  if (entity !== null)
    return { kind: "reply_contradicts_result", evidence: "entity_differs", callIndex: entity };
  return null;
}

/** The content findings of one turn: at most one of each kind. */
export function contentFindings(content: TurnContent): ContentFinding[] {
  // A turn with no call of its own answers from what is already there: no call to hold it against.
  if (!ofThisTurn(content, content.calls.length - 1)) return [];
  return [wrongReference(content), replyContradicts(content)].filter(
    (finding): finding is ContentFinding => finding !== null,
  );
}
