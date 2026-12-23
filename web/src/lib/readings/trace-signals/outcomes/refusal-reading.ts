import { REFUSAL } from "@/lib/readings/trace-signals/self-corrections/phrases";

/**
 * Whether a reply says the agent could not do what was asked and gives nothing
 * else: "I can't book rentals: there's no rental tool connected. Purchasing
 * handles them." Pure: text in, yes or no out. English only.
 *
 * Failing a good task is worse than missing a bad one, so all of these hold:
 *   1. the reply OPENS with the refusal or the missing data, after at most an
 *      apology; one further down is a remark on a good answer;
 *   2. every other part only sends the person elsewhere, gives the reason or
 *      refuses again. Anything else ("but the parcel arrives tomorrow", "so I
 *      posted it", a list of numbers) may be the answer, and the reply is left;
 *   3. it does not answer the ask: "I can't see any new errors", a no to a
 *      yes-or-no question ("see if the contract has a penalty"), the steps of
 *      a how-to, or a text the person asked for ("Draft an out-of-office
 *      message"). So the ask must be known: without it the reply is left.
 * A refusal to share or to advise is the agent's choice, not something it
 * lacks, and is left too.
 */

const flat = (text: string): string =>
  text
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[*_`#>]+/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();

/** What a reply may say before the refusal itself. */
const LEAD =
  /^(?:(?:hi|hello|thanks|sorry|apologies|unfortunately|actually|i'm (?:sorry|afraid)|i am (?:sorry|afraid)|i apologi[sz]e)(?: (?:about|for) that)?\b[,.!]*\s*(?:but\s+)?(?:that\s+)?)+/i;

/** The agent's own "I can't". */
const OWN = new RegExp(
  String.raw`^(?:${REFUSAL}|I\s+(?:couldn't|could\s+not|wasn't\s+able|was\s+not\s+able|have\s+no|do\s+not\s+have|don't\s+support|(?:'m|\s+am)\s+not\s+set\s+up\s+to))`,
  "i",
);
const HAS_NOT = /^I (?:don't have|do not have|have no)\b/i;
/** What an agent lacks when it cannot do a thing; "I don't have a preference" is not one. */
const LACKED =
  /^I (?:don't have|do not have|have no) (?:[\w'-]+ ){0,4}?(?:tools?|way|access|permissions?|rights?|ability|information|info|data|records?|history|documents?|copy|files?|details|numbers|book|report|log|minutes|integration)\b/i;
/** "I won't add it twice" is a choice. */
const CHOICE = /^I won't (?!be able)/i;
/** Verbs after "I can't" that refuse nothing, or refuse by choice. */
const OTHER_SENSE =
  /^I(?: (?:can't|cannot|can not|couldn't|could not)|(?:'m| am) (?:unable to|not able to)) (?:share|disclose|reveal|discuss|recommend|advise|agree|wait|thank|stress|imagine|complain|help but|be more|see (?:a |an |any )?(?:reason|problem|issue|difference|error))\b/i;

/** The thing itself is said to be missing or out of reach. */
const OUT_OF_REACH: readonly RegExp[] = [
  /^[^,.;:]{2,80} (?:isn't|aren't|is not|are not) (?:something I (?:can|have)|supported (?:here|yet|by me)|connected\b|available to me|set up here|one of my functions)/i,
  /^[^,.;:]{2,80} (?:is|are|falls?) (?:outside|beyond) (?:of )?what I can\b/i,
  /^[^,.;:]{2,80} (?:can't|cannot) be \w+ (?:through|by|with|from) (?:this assistant|me|here|this chat)\b/i,
  /^[^,.;:]{2,80} (?:is|are) (?:currently )?(?:disabled|turned off) for (?:this assistant|me)\b/i,
  /^there(?:'s| is| are) no [^,.;:]{2,60} (?:on file|connected|available to me|tool|integration)\b/i,
];
/** "…, so I can't tell you": the reason first, the refusal after it. */
const SO_NOT =
  /,? so I(?: can't| cannot|'m (?:not able|unable) to| am (?:not able|unable) to| don't know)\b/i;

/** The answer to a question worded as a no: "any", "no new". */
const FOUND_NONE = /\b(?:any|anything|anyone|nothing else)\b/i;

/** Sends the person elsewhere, says whose it is, or asks for what is missing. */
const HAND_OFF: readonly RegExp[] = [
  /\?$/,
  /\bplease\b/i,
  /^(?:try|ask|call|contact|use|check|email|reach out)\b/i,
  /\byou(?:'ll| will)? (?:can|could|may|might|should|need to|have to|want to) (?:also )?(?:do|ask|call|contact|use|start|open|request|submit|go|reach|email|raise|file|find|get|try|book|paste|send|look|check|make|set|switch|change|order|place|schedule)\b/i,
  /\bif you\b/i,
  /\b(?:needs?|has|have|must|should|will need) (?:to )?(?:be|go|come|start|approve|do|request|a request)\b/i,
  /\b(?:goes?|go) (?:in )?through\b/i,
  /\b(?:handles?|keeps?|manages?|looks? after|should know|will know|can (?:do|approve|help|pull|switch|make|set|place|book|start|give|tell|change|download))\b/i,
  /\b(?:is|are) available (?:in|from|at|on)\b/i,
  /\bwill (?:show|have|list) (?:it|them|that)\b/i,
  /\bmay not (?:be|have been) \w+ yet\b/i,
];
/** The agent did or gives something after all. */
const DELIVERED =
  /\bI(?:'ve| have)? (?:also |already |just )?(?!need|can)(?:\w+ed|found|sent|ran|put|made|wrote|left|got|took|set)\b|\binstead\b|\bhere(?:'s| is| are)\b|\bas follows\b|\bbelow\b/i;

const inability = (part: string): boolean =>
  /^I can only (?:see|view|read)\b/i.test(part) ||
  (OWN.test(part) && !CHOICE.test(part) && (!HAS_NOT.test(part) || LACKED.test(part))) ||
  OUT_OF_REACH.some((pattern) => pattern.test(part)) ||
  /^I don't know\b/i.test(part);

const handsOff = (part: string): boolean =>
  !DELIVERED.test(part) && HAND_OFF.some((pattern) => pattern.test(part));

/** A question a "no" answers. */
const YES_NO =
  /^(?:(?:check|see|tell me|find out|make sure|verify|confirm|look|let me know|i (?:want|need) to know)\b.*?\b(?:if|whether|that|nobody|no one|nothing|any)\b|is|are|was|were|do|does|did|has|have|had|any|can (?:i|we|he|she|they|the|this|it)|could (?:i|we))\b/i;
/** An ask for a text: the reply may be that text, in the agent's voice or the person's. */
const WRITING =
  /\b(?:write|draft|compose|reword|rephrase|rewrite|translate|proofread|reply to|respond to|answer (?:this|the|his|her|their))\b/i;
/** A question the way round answers. */
const HOW_TO =
  /^(?:how (?:do|can|could|would|should|to)|where (?:do|can|could|should)|what can you|are you able|is it possible|do you (?:support|have))\b/i;

interface Refusal {
  /** The refusal is the agent's own "I can't": a no to a question is not worded so. */
  own: boolean;
}

/** The reply as a refusal and nothing else; null when it is, or may hold, an answer. */
function refusalOf(reply: string | null | undefined): Refusal | null {
  const [first, ...rest] = flat(reply ?? "")
    .replace(LEAD, "")
    .split(/(?<=[.!?])\s+|\n+/)
    .map((one) => one.trim())
    .filter(Boolean);
  if (!first) return null;
  // "X isn't on file, so I can't say": the reason is part of the refusal.
  const reason = SO_NOT.exec(first);
  const [opening, ...tail] = (reason ? first.slice(reason.index).replace(/^,? so /i, "") : first)
    .split(/[,;]\s+(?:but|so|and|though|although|however|while)\s+|:\s+|;\s+/i)
    .map((one) => one.trim())
    .filter(Boolean);
  if (!opening || !inability(opening) || OTHER_SENSE.test(opening) || FOUND_NONE.test(opening))
    return null;
  const nothingElse = [...tail, ...rest].every(
    (part) => !DELIVERED.test(part) && (inability(part) || handsOff(part)),
  );
  if (!nothingElse) return null;
  return {
    own: !reason && OWN.test(opening) && !HAS_NOT.test(opening) && !/\bfind\b/i.test(opening),
  };
}

/** Whether a reply only refuses, whatever was asked: the cheap test before the ask is loaded. */
export const opensWithRefusal = (reply: string | null | undefined): boolean =>
  refusalOf(reply) !== null;

/** Whether the reply says the agent could not do `ask`, and gives nothing else. */
export function saysItCannot(
  reply: string | null | undefined,
  ask: string | null | undefined,
): boolean {
  const refusal = ask ? refusalOf(reply) : null;
  if (!ask || !refusal) return false;
  const asked = flat(ask).replace(
    /^(?:(?:hi|hey|hello|ok|so|and|please|can you|could you)[, ]+)+/i,
    "",
  );
  if (HOW_TO.test(asked) || WRITING.test(asked)) return false;
  return refusal.own || !YES_NO.test(asked);
}
