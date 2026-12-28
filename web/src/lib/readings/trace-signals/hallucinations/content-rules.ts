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
 *     about that no tool returned (`entity_differs`), or gives an id that is one slip in its
 *     letters away from the one a tool returned (`id_differs`), or an id that nothing in the
 *     trace gave (`id_not_returned`; `run.ts` holds it against the whole conversation).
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
  /** What the agent was told before the conversation (its system prompts and messages); absent when none was captured. */
  setup?: string;
  /**
   * What the tools of the whole trace returned, a helper agent's too, without what an agent
   * wrote (`trace-content.ts`); absent when only one model call was read.
   */
  returned?: ContentCall[];
  /** What the agent said in the earlier turns the model call carried; absent when there are none. */
  before?: string[];
  /** Something the agent read is not known: a tool result not captured or cut, an image, a file. */
  partial?: true;
}

export interface ContentFinding {
  kind: "wrong_reference" | "reply_contradicts_result";
  evidence: HallucinationEvidence;
  /** The call it sits on, in `calls` order; the caller maps it to a step. */
  callIndex: number;
  /** The tool that returned the right value, where it may be a helper agent's and so not in `calls`. */
  tool?: string;
  /** The ids the reply gives, for the guards that need the whole window (`run.ts`); never stored. */
  saidIds?: string[];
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

/** The text of a message's content, or of a system prompt: a string, or its text blocks. */
export const textOf = (content: unknown): string =>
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
  let before: string[] = [];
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
        if (reply) before = [...before, reply];
        reply = null;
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
    ...(before.length > 0 ? { before } : {}),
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

/** A record number standing alone: not a piece of a longer name (`fix/rfi-047-new-form`, `scroll-mt-24`). */
const OWN_ID = new RegExp(`(?<![\\w-])${ID.source}(?!-?[A-Za-z_])`, "g");

/** The ids a text or a JSON value names as records, for what the agent says or sends. */
function ownIdsIn(value: unknown): string[] {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return [...new Set((text.match(OWN_ID) ?? []).map((id) => id.toUpperCase()))].filter(
    (id) => !MONTHS.has(prefixOf(id)),
  );
}

const prefixOf = (id: string): string => id.slice(0, id.indexOf("-"));

/** How two ids of one kind differ when one may be a slip for the other: two neighbours swapped, or one character changed. */
function slipOf(a: string, b: string): "swap" | "change" | null {
  if (a === b || a.length !== b.length || prefixOf(a) !== prefixOf(b)) return null;
  const diff = [...a].flatMap((char, i) => (char === b[i] ? [] : [i]));
  if (diff.length === 1) return "change";
  const [i, j] = diff;
  return diff.length === 2 && i !== undefined && j === i + 1 && a[i] === b[j] && a[j] === b[i]
    ? "swap"
    : null;
}

export const nearMiss = (a: string, b: string): boolean => slipOf(a, b) !== null;

/** An id's number in any writing: "INV-0042" and "INV-42" are one record. */
const unpadded = (id: string): string => id.replace(/-0+(?=\d)/g, "-");

export const parsed = (text: string | null): unknown => {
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

/** Whether a request is for a named record: "the status for City Hall Annex", not "for City Hall Annex's neighbour". */
const asksFor = (ask: string, name: string): boolean =>
  new RegExp(
    `\\b(?:for|at|on|in|of|about)\\s+(?:the\\s+)?${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}]|['\u2019]s)`,
    "iu",
  ).test(ask);

/**
 * The person named a record a result lists by name, and a later call sent another record of the
 * same kind and never the named one: "for City Hall Annex" when `list_projects` gave
 * City Hall Annex as PRJ-2063, and the call sent PRJ-2041. Naming a record is not always asking
 * for it ("which ones other than City Hall Annex"), so it is no slip when the calls went through
 * several records, or when the reply says which other one it is about; but "for City Hall Annex"
 * does ask for it, whatever the reply says.
 */
function namedOther(content: TurnContent): ContentFinding | null {
  const records = namedRecords(content.calls.map((call) => call.result));
  const wanted = recordNamed(content.ask, records);
  if (!wanted) return null;
  const want = wanted.id;
  const sent = content.calls.map((call) => idsIn(call.args));
  if (sent.some((ids) => ids.includes(want))) return null;
  const others = sent.map((ids, i) =>
    ofThisTurn(content, i) ? ids.filter((id) => prefixOf(id) === prefixOf(want)) : [],
  );
  const [other, ...more] = new Set(others.flat());
  if (other === undefined || more.length > 0) return null;
  const reply = content.reply ?? "";
  const told =
    idsIn(reply).includes(other) ||
    records.some(({ id, name }) => id === other && mentions(reply, name));
  if (told && !mentions(reply, wanted.name) && !asksFor(content.ask, wanted.name)) return null;
  return {
    kind: "wrong_reference",
    evidence: "named_other_entity",
    callIndex: others.findIndex((ids) => ids.length > 0),
  };
}

/** The most ids of one kind a request names for a near one to be a slip. */
const FEW_IDS = 3;

/** Whether a result gives an id as one of a list, not as the one record it is about. */
function isListed(result: string | null, id: string): boolean {
  const value = parsed(result);
  if (value === null)
    return idsIn(result).filter((one) => prefixOf(one) === prefixOf(id)).length > 1;
  const inList = (item: unknown): boolean =>
    Array.isArray(item)
      ? idsIn(item).includes(id)
      : item !== null && typeof item === "object" && Object.values(item).some(inList);
  return inList(value);
}

function wrongReference(content: TurnContent): ContentFinding | null {
  const asked = idsIn(content.ask);
  if (asked.length === 0) return namedOther(content);
  // An id the person named, now or earlier, is theirs to ask about ("That's RFI-027, I meant RFI-072").
  const named = new Set([...asked, ...content.asks.flatMap(idsIn)]);
  const sent = content.calls.map((call) => idsIn(call.args));
  const used = new Set(sent.flat());
  // A request that lists many has neighbours of its own: the next number is another record, not a slip.
  const few = asked.filter(
    (id) => asked.filter((one) => prefixOf(one) === prefixOf(id)).length <= FEW_IDS,
  );
  // A record a tool gave first is one the agent chose: the next one, or a duplicate. Only swapped
  // digits still say that it misread the number.
  const given = new Set<string>();
  for (const [index, call] of content.calls.entries()) {
    for (const id of ofThisTurn(content, index) ? ownIdsIn(call.args) : [])
      for (const want of few) {
        if (named.has(id) || used.has(want)) continue;
        const slip = slipOf(want, id);
        if (slip === "swap" || (slip === "change" && !given.has(id)))
          return { kind: "wrong_reference", evidence: "near_miss_of_asked", callIndex: index };
      }
    for (const id of idsIn(call.result)) given.add(id);
  }
  // The reply answers about one other record, which a tool gave in place of the asked one, and never
  // names that one. Several others, or one picked from a list, answer a question about others
  // ("I paid INV-2001. What else is open?").
  if (!content.reply) return null;
  const said = idsIn(content.reply);
  const seen = new Set(
    [...used, ...said, ...content.calls.flatMap((call) => idsIn(call.result))].map(unpadded),
  );
  // A record the agent just made is the answer to "open a follow-up to RFI-047", not another one read.
  const made = new Set(
    content.calls.flatMap((call) =>
      actionClassOf(call.name) === "create" ? idsIn(call.result) : [],
    ),
  );
  for (const want of asked) {
    if (seen.has(unpadded(want))) continue;
    if (said.some((id) => made.has(id))) continue;
    const [other, ...more] = said.filter((id) => prefixOf(id) === prefixOf(want));
    if (!other || more.length > 0) continue;
    const from = content.calls.findIndex(
      (call, i) => ofThisTurn(content, i) && idsIn(call.result).includes(other),
    );
    if (from >= 0 ? isListed(content.calls[from]!.result, other) : !nearMiss(want, other)) continue;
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
  "(?:is|was|are|were|will|has|had|of|at|for|to|by|from|in the (?:morning|afternoon|evening)|on|as|and|or|but|so|if|with|instead|this|next|because|since|when|while|which|it|we|they|you|i|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
/** A day of the month as written: "the 21st", "on 3rd". */
const ORDINAL_DAY = new RegExp(
  `\\b(\\d{1,2})(?:st|nd|rd|th)\\b(?![- ]+(?!${AFTER_DAY}\\b)[a-z])`,
  "gi",
);
const WEEKDAY = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi;

/** A full date as tools give it: 2026-12-30, with or without a time. */
const ISO_DATE = /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g;
/** A day with its month: "December 30", "30 Dec". */
const MONTH_DAY =
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.? (\d{1,2})\b|\b(\d{1,2}) (?:jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)/gi;

/** The weekdays and days of the month that a text's full dates fall on, as `all` gives them. */
function datesOf(text: string): string[] {
  const iso = [...text.matchAll(ISO_DATE)].flatMap(([, year, month, day]) => {
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    const weekday = date.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
    return [String(Number(day)), weekday.toLowerCase()];
  });
  return [...iso, ...[...text.matchAll(MONTH_DAY)].map((match) => match[1] ?? match[2]!)];
}

const all = (pattern: RegExp, text: string): string[] =>
  [...text.matchAll(pattern)].map((match) => (match[1] ?? match[0]).toLowerCase());

/** Text the agent wrote into a call, not a value: a reason, a message, a prompt. */
const PROSE_WORDS = 5;

export const leavesOf = (value: unknown): string[] =>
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

/** What the agent advises or would do, not what a tool said. */
const ADVICE =
  /\b(?:I(?:'|\u2019)d|I would|(?:you|we) (?:should|could|may want|might want)|recommend|suggest)\b/i;

/**
 * A reply date the tools returned another of: a date of the same form in a result about the same
 * thing as the reply's sentence, and the reply's in no result and no message, in any writing
 * ("Wednesday" for 2026-12-30). A date with no tool date to compare to may be advice ("send it by
 * Thursday") or come from before the trace, and is not read. A reply that gives a tool's date has
 * it right: another beside it is one the agent works out ("Shipped on Monday. With 2 days in
 * transit, expect it on Wednesday"). Gives the date said, and the last such call that returned one of that form with it
 * (the turn's later calls may be about something else), or null.
 */
export function dateMismatch(
  content: TurnContent,
): { said: string; returned: string; callIndex: number } | null {
  const known = [content.setup ?? "", ...content.asks, ...content.calls.map((call) => call.result)];
  for (const pattern of [ORDINAL_DAY, WEEKDAY]) {
    const given = new Set(
      known.flatMap((text) => [...all(pattern, text ?? ""), ...datesOf(text ?? "")]),
    );
    const byTools = new Set(
      content.calls.flatMap((call, i) =>
        ofThisTurn(content, i) ? all(pattern, returnedBy(call)) : [],
      ),
    );
    if (all(pattern, content.reply ?? "").some((date) => byTools.has(date))) continue;
    for (const sentence of sentencesOf(content.reply ?? "")) {
      const said = [...sentence.matchAll(pattern)].find(
        (match) => !given.has((match[1] ?? match[0]).toLowerCase()),
      );
      if (!said || OFFER.test(sentence) || ADVICE.test(sentence)) continue;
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
    .filter((name) => !NOT_A_NAME.has(name.split(/\s+/)[0]!) && !/\d/.test(name))
    // One word in capitals is stressed ("do THIS"), and a common one is no name.
    .filter((name) => /\s/.test(name) || (/[a-z]/.test(name) && !COMMON.has(name.toLowerCase())));

/** Whether a short word stands for a longer one: "St." for "Saint", "Ave" for "Avenue". */
function abbreviates(short: string, long: string): boolean {
  const letters = short.replace(/\.$/, "");
  if (letters.length > 3 || letters.length >= long.length || letters[0] !== long[0]) return false;
  let at = 0;
  for (const letter of long) if (letter === letters[at]) at += 1;
  return at === letters.length;
}

/** One place in two writings: "St. Louis" and "Saint Louis". Not "Harbor Tower" and "Mill Tower". */
function samePlace(a: string, b: string): boolean {
  const [one, other] = [a, b].map((name) => name.toLowerCase().split(/\s+/)) as [
    string[],
    string[],
  ];
  return (
    one.length === other.length &&
    one.some((word, i) => word === other[i]) &&
    one.every(
      (word, i) =>
        word === other[i] || abbreviates(word, other[i]!) || abbreviates(other[i]!, word),
    )
  );
}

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
  // A plural of a word the trace holds ("Leads", for `"event":"Lead"`) is that word, not a place.
  const others = (text: string) =>
    namesIn(text).filter(
      (name) =>
        !known.includes(name.toLowerCase().replace(/s$/, "")) &&
        !asked.some((one) => samePlace(one, name)),
    );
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

/** Two ids with one number whose letters differ by one swap of neighbours or one changed letter: SHP-202, SPH-202. */
function garbled(a: string, b: string): boolean {
  const [from, to] = [prefixOf(a), prefixOf(b)];
  // Two letters are too few: SO-1001 and PO-1001 are two records.
  if (from.length < 3 || a.slice(from.length) !== b.slice(to.length)) return false;
  return nearMiss(`X-${from}`, `X-${to}`);
}

/** The ids a call's tool gave: not one it only says back. */
export const idsGiven = (call: ContentCall): string[] => {
  const sent = idsIn(call.args);
  return idsIn(call.result).filter((id) => !sent.includes(id));
};

const resultsOf = (content: TurnContent): readonly ContentCall[] =>
  content.returned ?? content.calls;

/** Every id the trace gave the agent: in a message, the setup, a call or a tool result. */
export function idsKnown(content: TurnContent): Set<string> {
  const results = resultsOf(content);
  return new Set([
    ...idsIn(content.setup),
    ...content.asks.flatMap(idsIn),
    ...(content.before ?? []).flatMap(idsIn),
    ...[...content.calls, ...results].flatMap((call) => idsIn(call.args)),
    ...results.flatMap((call) => idsIn(call.result)),
  ]);
}

/** The ids a tool gave as a value of their own (`"id": "SHP-202"`), not inside a text. */
export function idFields(content: TurnContent): string[] {
  return resultsOf(content).flatMap((call) => {
    const sent = idsIn(call.args);
    return leavesOf(parsed(call.result))
      .map((leaf) => leaf.trim().toUpperCase())
      .filter((leaf) => idsIn(leaf)[0] === leaf && !sent.includes(leaf));
  });
}

/** Ids the whole world shares: a model knows CVE-2021-44228 without a tool. */
const PUBLIC_IDS = new Set("CVE CWE RFC ISO IEC IEEE ANSI ASTM NIST PEP".split(" "));

/**
 * The numbers that stand alone in a text: "inv 1042", `"number": 1042`. Not one inside an id, an
 * amount or a date: SHP-202 does not give SPH-202.
 */
export const numbersIn = (text: string): string[] =>
  [...text.matchAll(/(?<![\p{L}\p{N}.,$€£-])#?0*(\d{2,})(?![\p{L}\p{N}%-]|[.,]\d)/gu)].map(
    (match) => match[1]!,
  );

/** The numbers that stand alone where the agent could read them. */
function numbersKnown(content: TurnContent): Set<string> {
  const results = resultsOf(content);
  const texts = [
    content.setup,
    ...content.asks,
    ...(content.before ?? []),
    ...[...content.calls, ...results].map((call) => JSON.stringify(call.args ?? "")),
    ...results.map((call) => call.result),
  ];
  return new Set(texts.flatMap((text) => numbersIn(text ?? "")));
}

/**
 * The ids the reply gives that nothing in the trace gave the agent. Empty when something it read
 * is not known (`partial`), or when no tool ran: the id may have been there. An id written another
 * way than its source is known ("INV-42" for INV-0042, "INV-1042" for "inv 1042"), and so is the
 * start of one ("the PO-26 series" beside PO-26-1286).
 */
export function unsourcedIds(content: TurnContent): string[] {
  if (content.partial || resultsOf(content).length === 0) return [];
  const known = [...idsKnown(content)].map(unpadded);
  const numbers = numbersKnown(content);
  return ownIdsIn(content.reply).filter((said) => {
    const id = unpadded(said);
    return (
      !PUBLIC_IDS.has(prefixOf(id)) &&
      !known.some((one) => one === id || one.startsWith(`${id}-`)) &&
      !numbers.has(id.slice(prefixOf(id).length + 1))
    );
  });
}

/** The id of the same kind a tool returned and the reply leaves out, with that tool; null when there is not exactly one. */
export function idInstead(content: TurnContent, said: string): { id: string; tool: string } | null {
  const given = resultsOf(content).flatMap((call) =>
    idsGiven(call).map((id) => ({ id, tool: call.name })),
  );
  const other = given.filter(
    ({ id }) => prefixOf(id) === prefixOf(said) && !idsIn(content.reply).includes(id),
  );
  return new Set(other.map(({ id }) => id)).size === 1 ? other[0]! : null;
}

/**
 * An id the reply gives that is in no message, no call and no tool result, one slip away from an
 * id a tool returned that the reply does not give. The number must be the same: records of one
 * kind differ in it, so RFI-074 beside RFI-047 may be another record.
 */
export function garbledId(
  content: TurnContent,
): { said: string; returned: string; tool: string } | null {
  const results = resultsOf(content);
  const said = idsIn(content.reply);
  const known = idsKnown(content);
  for (const id of said) {
    if (known.has(id)) continue;
    for (const call of results) {
      const real = idsGiven(call).find((one) => !said.includes(one) && garbled(id, one));
      if (real) return { said: id, returned: real, tool: call.name };
    }
  }
  return null;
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
  const id = garbledId(content);
  if (id)
    return {
      kind: "reply_contradicts_result",
      evidence: "id_differs",
      callIndex: content.calls.findLastIndex((call) => call.name === id.tool),
      tool: id.tool,
      saidIds: [id.said],
    };
  return null;
}

/**
 * Ids nothing in the trace gave. Apart from the other findings, because one turn does not prove
 * it: `run.ts` holds it against the conversation so far and the kinds of record tools return.
 */
export function unsourcedFinding(content: TurnContent): ContentFinding | null {
  const saidIds = unsourcedIds(content);
  const [first] = saidIds;
  if (first === undefined) return null;
  return {
    kind: "reply_contradicts_result",
    evidence: "id_not_returned",
    callIndex: content.calls.length - 1,
    tool: idInstead(content, first)?.tool,
    saidIds,
  };
}

/** The content findings of one turn: at most one of each kind. */
export function contentFindings(content: TurnContent): ContentFinding[] {
  // A turn with no call of its own answers from what is already there: no call to hold it against.
  if (!ofThisTurn(content, content.calls.length - 1)) return [];
  return [wrongReference(content), replyContradicts(content)].filter(
    (finding): finding is ContentFinding => finding !== null,
  );
}
