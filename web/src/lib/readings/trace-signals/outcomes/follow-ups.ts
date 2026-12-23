/**
 * Whether a turn goes on with the task of the turn before it, read by rules
 * from the person's messages where no model read them (`tasks.ts` joins the
 * turns). Pure: messages in, one closed word per turn out.
 *
 *   retry      the message only asks to try again ("Can you try again?")
 *   repeat     it asks for the same thing again: the same words, whatever
 *              their order, manners and urgency. Any other word, number or id is another ask:
 *              "PO-771 delivery status?" and "PO-717 delivery status?" are two
 *   objection  it opens by saying the answer was wrong ("That's not right",
 *              "I meant Ana Vidal")
 *   pause      no message at all: the ledger cut one run of work at a silence,
 *              and the work went on with no new search
 *
 * Two tasks joined hide one of them, so the rules read clear wording only, in
 * English (a repeat in any language), and leave the rest apart. A retry and a
 * repeat after a turn that succeeded are a fresh look: the fold does not join
 * them (`segmentTasks`).
 *
 * PRIVACY: messages are read in memory and dropped; only the word is used, and
 * it is not stored.
 */

export const FOLLOW_UPS = ["retry", "repeat", "objection", "pause"] as const;

export type FollowUp = (typeof FOLLOW_UPS)[number];

/** One stored turn of a session, as the follow-up reading sees it. */
export interface FollowUpTurn {
  turnId: string;
  sessionId: string;
  startedAt: Date;
  endedAt: Date;
  /** What the person wrote to start the turn; null when it was not sent. */
  message: string | null;
  /** The turn starts where the ledger cut a silence (`ended_by = 'gap'`), and not on a turn the client declared. */
  afterPause: boolean;
  searches: number;
}

/** A repeat later than this after the turn before is a new ask: a person who comes back, or a schedule. */
const REPEAT_WITHIN_MS = 30 * 60_000;
/** A message this short can only be a retry. */
const RETRY_MAX_WORDS = 12;
/** A repeat of fewer words than this ("yes", "go on") says nothing. */
const REPEAT_MIN_WORDS = 2;

/** One reading form: straight quotes, single spaces. */
const flat = (text: string): string =>
  text
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/\s+/g, " ")
    .trim();

const MANNERS = String.raw`(?:(?:please|just|ok(?:ay)?|hey|hi|so|and|then|can you|could you|would you|will you|let's)[, ]+)*`;
const AGAIN = String.raw`(?:again|once more|one more time|another (?:go|try|shot))`;
const RETRY = new RegExp(
  String.raw`^${MANNERS}(?:(?:try|retry|check|run|do|look|give)(?: (?:it|that|this))?(?: ${AGAIN})|retry(?: (?:it|that|this))?|${AGAIN})(?:,? (?:please|now|thanks))*$`,
  "i",
);
/** Words that only say the last try did not work. */
const NO_LUCK =
  /^(?:(?:still )?(?:nothing|no luck|not working|no answer)(?: yet| now)?|any luck(?: now| yet| this time)?|(?:it|that|this) (?:still )?(?:failed|didn't work|doesn't work|isn't working|is not working)(?: again)?|this is the \w+ time (?:it|this|that)(?: has|'s)? failed)$/i;

const sentencesOf = (text: string): string[] =>
  text
    .split(/[.!?;]+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);

function isRetry(text: string): boolean {
  if (text.split(" ").length > RETRY_MAX_WORDS) return false;
  const sentences = sentencesOf(text);
  return (
    sentences.length > 0 &&
    sentences.every((sentence) => RETRY.test(sentence) || NO_LUCK.test(sentence))
  );
}

/** Words that change how a thing is asked, not what is asked. */
const FILLER: ReadonlySet<string> = new Set(
  "please hey hi hello ok okay so well and again still just really urgent urgently asap now quickly need know i it's its i'm waiting thanks thank".split(
    " ",
  ),
);

const wordsOf = (text: string): string[] =>
  text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'_-]*/gu) ?? [];

/** What a message asks, as a set of words; its numbers and ids stay, in order. */
function askOf(text: string): { words: Set<string>; numbers: string } {
  const words = wordsOf(text);
  return {
    words: new Set(words.filter((word) => !FILLER.has(word))),
    numbers: words.filter((word) => /\p{N}/u.test(word)).join(" "),
  };
}

function sameAsk(before: string, next: string): boolean {
  const [a, b] = [askOf(before), askOf(next)];
  return (
    a.words.size >= REPEAT_MIN_WORDS &&
    a.words.size === b.words.size &&
    a.numbers === b.numbers &&
    [...a.words].every((word) => b.words.has(word))
  );
}

/**
 * The openings that say the answer was wrong. Each is read at the start of the
 * message, after an optional "no". What a person says of their own affairs is
 * not one: "You sent me the wrong shoes", "It was the wrong size".
 */
const OBJECTIONS: readonly RegExp[] = [
  // "That's not right", "this isn't what I asked for".
  /^(?:that|this|those|these)(?:'s| is| are| was| were) not (?:right|correct|true|what i (?:asked|meant|wanted|said))/i,
  /^(?:that|this|those|these) (?:isn't|aren't|wasn't|weren't) (?:right|correct|true|what i (?:asked|meant|wanted|said))/i,
  // "That's the wrong project".
  /^(?:that|those)(?:'s| is| are| was| were) (?:the )?wrong\b/i,
  /^(?:this|these)(?:'s| is| are) (?:the )?wrong\b/i,
  /^wrong(?:[,.!]|$)/i,
  // "I meant Ana Vidal"; "I meant to ask" opens a new one.
  /^(?:(?:not|that's) [^.!?]{1,40}, )?i (?:meant(?! to\b)|said)\b/i,
  // "I asked about Porto, not Portland"; "I asked for a refund last week" is a story.
  /^i (?:asked (?:for|about)|wanted) [^.!?]*\b(?:not|instead of)\b/i,
  // "You gave me last year's date".
  /^you (?:gave|showed|told|used|picked|read|got)\b[^.!?]*\b(?:wrong|last (?:year|month|week)|instead of|not the)\b/i,
  // "Those look like last year's rates. Can you fix that?"
  /^(?:that|those|these|this) looks? (?:like|wrong|off)\b.*\b(?:fix|correct|redo) (?:that|this|it|them)\b/i,
];

const NO = /^(?:no|nope|nah)[,.!]? (?=\S)/i;

function isObjection(text: string): boolean {
  const said = text.replace(NO, "");
  return OBJECTIONS.some((pattern) => pattern.test(said));
}

/** How a message follows up the messages of the task before it (oldest first); null when it asks for something new. */
export function followUpOf(before: readonly string[], message: string): FollowUp | null {
  const text = flat(message);
  if (isObjection(text)) return "objection";
  if (isRetry(text)) return "retry";
  return before.some((one) => sameAsk(flat(one), text)) ? "repeat" : null;
}

/**
 * How each turn follows the one before it in its session, by turn id; a turn
 * that starts something new is absent. Turns in any order. A repeat is
 * compared with every message of the task so far: "Try again?" may stand
 * between an ask and its repeat.
 */
export function followUps(turns: readonly FollowUpTurn[]): Map<string, FollowUp> {
  const out = new Map<string, FollowUp>();
  const ordered = [...turns].sort(
    (a, b) => a.startedAt.getTime() - b.startedAt.getTime() || (a.turnId < b.turnId ? -1 : 1),
  );
  const last = new Map<string, { turn: FollowUpTurn; asks: string[] }>();
  for (const turn of ordered) {
    const before = last.get(turn.sessionId);
    const own = turn.message === null ? [] : [turn.message];
    let follow: FollowUp | null = null;
    if (before && turn.message === null) {
      if (turn.afterPause && turn.searches === 0) follow = "pause";
    } else if (before && turn.message !== null && before.asks.length > 0) {
      follow = followUpOf(before.asks, turn.message);
      const quiet = turn.startedAt.getTime() - before.turn.endedAt.getTime();
      if (follow === "repeat" && quiet > REPEAT_WITHIN_MS) follow = null;
    }
    if (follow) out.set(turn.turnId, follow);
    last.set(turn.sessionId, { turn, asks: follow && before ? [...before.asks, ...own] : own });
  }
  return out;
}
