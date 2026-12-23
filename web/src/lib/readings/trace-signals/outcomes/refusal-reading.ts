import { REFUSAL } from "@/lib/readings/trace-signals/self-corrections/phrases";

/**
 * What a reply that gives nothing says, in the turn's own words:
 *   cannot   the agent cannot do what was asked: "I can't book rentals: there's
 *            no rental tool connected. Purchasing handles them."
 *   no_data  it did not find, see or reach something: "I couldn't find the
 *            lease." The same words are the right answer to a search, or to an
 *            ask for what is missing, so nothing tells a failure from an answer.
 * Pure: text in, one closed word or null out. English only.
 *
 * Only `cannot` may fail a task, and failing a good task is worse than missing
 * a bad one, so all of these hold:
 *   1. the reply OPENS with it, after at most an apology; one further down is
 *      a remark on a good answer;
 *   2. every other part only sends the person elsewhere, gives the reason or
 *      refuses again. Anything else ("but the parcel arrives tomorrow", "so I
 *      posted it", a list of numbers) may be the answer, and the reply is left;
 *   3. `cannot` is said of an action, in the present ("I can't delete"), or of
 *      a missing tool or right. "I couldn't delete it" is a try that failed,
 *      and any verb that is not a known action is `no_data` at most;
 *   4. the ask is for an act, not for something to look up or tell;
 *   5. it does not answer the ask: a question about what the agent can do, a
 *      no to a yes-or-no question, the steps of a how-to, or a text the person
 *      asked for ("Draft an out-of-office message"). So the ask must be known.
 * A refusal to share or to advise is the agent's choice, and is left too.
 */

export type RefusalKind = "cannot" | "no_data";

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
/**
 * What an agent lacks when it cannot act: "I don't have a tool for refunds" is
 * said as "for refunding", "to refund" or alone. "I have no way to check" is
 * about data, and "I don't have a tool on record for Bay 3" is an answer.
 */
const LACKED_MEANS =
  /^I (?:don't have|do not have|have no) (?:[\w'-]+ ){0,3}?(?:tools?|way|permissions?|rights?|ability|integration)(?=[.,:;]|$| connected\b| (?:for|of) (?:that|this|it\b|\w+ing\b)| (?:to|that)\b)(?! (?:to|of|for|that (?:can|could|would|lets me)) (?:find|see|look|check|tell|know|view|verif|confirm|access|search|read|show|open|reach|get|retriev|determin|identif|measur|track|list))/i;
/** What it lacks when it cannot answer. */
const LACKED_DATA =
  /^I (?:don't have|do not have|have no) (?:[\w'-]+ ){0,4}?(?:access|information|info|data|records?|history|documents?|copy|files?|details|numbers|book|report|log|minutes)\b/i;
/** The acts an agent may be asked to do. Finding, seeing, showing and confirming are not among them. */
const ACTS =
  "accept|activate|add|adjust|alter|apply|approve|archive|arrange|assign|authori[sz]e|block|book|buy|call|cancel|change|charge|close|convert|copy|create|deactivate|delete|deploy|dial|disable|dispatch|edit|email|enable|enrol|enroll|erase|exchange|execute|export|extend|file|fill|forward|generate|grant|hire|import|install|invite|issue|launch|lock|mail|make|merge|modify|move|notify|order|pause|pay|phone|place|play|post|print|process|publish|purchase|push|raise|record|refund|register|remove|rename|renew|reschedule|reserve|reset|restart|restore|resume|revoke|ring|run|schedule|send|set|ship|sign|start|stop|submit|subscribe|swap|switch|text|top|transfer|trigger|turn|unlock|unsubscribe|update|upgrade|upload|waive|withdraw";
/** "I can't delete", "I'm not able to directly book": an act, now. "I can't call it a bug" is a judgment. */
const CANNOT_ACT = new RegExp(
  String.raw`^,?\s*(?:but\s+)?I(?: (?:can't|cannot|can not|won't be able to)|(?: am|'m) (?:unable|not able|not set up|not allowed|not authori[sz]ed) to)(?: (?:actually|directly|currently|just|simply|also|yet|physically|personally))? (?:do (?:that|this|it|so)|${ACTS})\b(?! (?:(?:it|this|that) an?\b|sense\b|out\b|sure\b|promises\b))`,
  "i",
);
/** "I don't have a preference": nothing is missing. */
const NO_LACK =
  /^I (?:don't have|do not have|have no) (?:[\w'-]+ ){0,2}?(?:preferences?|opinions?|feelings?|questions?|concerns?|doubts?|objections?|plans?|problems?|issues?|changes?|suggestions?)\b/i;
/** "I won't add it twice" is a choice. */
const CHOICE = /^I won't (?!be able)/i;
/** Verbs after "I can't" that refuse nothing, or refuse by choice. */
const OTHER_SENSE =
  /^I(?: (?:can't|cannot|can not|couldn't|could not)|(?:'m| am) (?:unable to|not able to)) (?:share|disclose|reveal|discuss|recommend|advise|agree|wait|thank|stress|imagine|complain|help but|be more|see (?:a |an |any )?(?:reason|problem|issue|difference|error))\b/i;

/** The action itself is said to be out of the agent's reach. */
const OUT_OF_REACH: readonly RegExp[] = [
  /^[^,.;:]{2,80} (?:isn't|aren't|is not|are not) (?:something I(?:'m able to| am able to| can) (?:do|make|help with|handle)|supported (?:here|yet|by me)|one of my functions)\b/i,
  /^(?:that|this)(?:'s| is) (?:not something|beyond what|outside what) I(?:'m able to| am able to| can) (?:do|help with|handle)\b/i,
  // "The printer isn't connected" is an answer; an activity that is not connected is not.
  /^\w+ing \w[^,.;:]{0,80} (?:isn't|is not) (?:connected|available to me|set up here)\b/i,
  /^[^,.;:]{2,80} (?:is|are|falls?) (?:outside|beyond) (?:of )?what I can do\b/i,
  /^[^,.;:]{2,80} (?:can't|cannot) be \w+ (?:through|by) (?:this assistant|me|this chat)\b/i,
  /^\w+ing\b[^,.;:]{0,80} is (?:currently )?(?:disabled|turned off) for (?:this assistant|me)\b/i,
];
/** The data is said to be missing or out of reach. */
const NO_DATA: readonly RegExp[] = [
  /^[^,.;:]{2,80} (?:isn't|aren't|is not|are not) (?:connected|available to me|something I have)\b/i,
  /^there(?:'s| is| are) no [^,.;:]{2,60} (?:on file|connected|available to me|tool|integration)\b/i,
  /^I can only (?:see|view|read)\b/i,
  /^I don't know\b/i,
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
  /\byou(?:'ll| will|'d| would)? (?:can|could|may|might|should|need to|have to|want to) \w+/i,
  /\b(?:admins?|administrators?|managers?|teams?|desk|support|office|owners?|department|staff|reception(?:ist)?|supervisors?|colleagues?|provider|branch|someone)\b[^.]*\b(?:can|could|has to|have to|needs? to|must|should|would|handles?|does|looks? after)\b/i,
  /^(?:that|this|it|doing (?:so|that))(?: would| will)? (?:requires?|needs?|has to)\b/i,
  /^I(?: can only|'m only able to| only have) (?:see|view|read|look|search|check)\b/i,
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
  /\bI(?:'ve| have)? (?:also |already |just )?(?!need|can)(?:\w+ed|found|sent|ran|put|made|wrote|left|got|took|set)\b|\binstead\b|\bhere(?:'s| is| are)\b|\bas follows\b|\bbelow\b|\b(?:is|are|was|were|has been|have been) (?:already |now )?(?:sent|created|updated|booked|done|ready|attached|saved|there|on its way|in your)\b/i;

/** What one part of a reply says the agent cannot do or does not have; null when it says something else. */
function kindOf(part: string): RefusalKind | null {
  if (OTHER_SENSE.test(part) || CHOICE.test(part)) return null;
  if (
    CANNOT_ACT.test(part) ||
    LACKED_MEANS.test(part) ||
    OUT_OF_REACH.some((pattern) => pattern.test(part))
  )
    return "cannot";
  if (NO_DATA.some((pattern) => pattern.test(part))) return "no_data";
  if (HAS_NOT.test(part)) return LACKED_DATA.test(part) ? "no_data" : null;
  return OWN.test(part) ? "no_data" : null;
}

const handsOff = (part: string): boolean =>
  !DELIVERED.test(part) && HAND_OFF.some((pattern) => pattern.test(part));

/** A question a "no" answers. */
const YES_NO =
  /^(?:(?:check|see|tell me|find out|make sure|verify|confirm|look|let me know|i (?:want|need) to know)\b.*?\b(?:if|whether|that|nobody|no one|nothing|any)\b|is|are|was|were|do|does|did|has|have|had|any|can (?:i|we|he|she|they|the|this|it)|could (?:i|we))\b/i;
/** An ask to look something up or to tell: a "can't" about it is about data. */
const LOOKUP =
  /^(?:which|who|whose|what|when|where|why|list|show|find|look|search|tell me|check|see|name|count|summari[sz]e|get me|give me|pull up)\b/i;
/** An ask for a text: the reply may be that text, in the agent's voice or the person's. */
const WRITING =
  /\b(?:write|draft|compose|reword|rephrase|rewrite|translate|proofread|reply to|respond to|answer (?:this|the|his|her|their))\b/i;
/** A question about the agent itself: its limits are the answer. "Can you book the hall?" is an ask, "Can you book halls?" may be either. */
const ABOUT_AGENT =
  /\b(?:(?:what|which|where|when|why|anything|everything|things?|list|tell me|name)\b.*\b(?:you (?:can|can't|cannot|could|are|aren't|do|don't)|(?:can|can't|cannot|could|are|aren't|do|don't) you)|your (?:limits?|limitations?|permissions?|scope|capabilit(?:y|ies)|abilit(?:y|ies)|tools?|access|role))\b|^(?:are|do|have|did|were|would) you\b|\byou(?:'re| are)? (?:able|allowed|capable|unable|permitted)\b/i;
/** "Can you book halls?": no one thing is named, so it may only ask whether. */
const WHETHER_ABLE =
  /^(?:can|could) you (?!.*\b(?:the|this|that|these|those|my|our|me|us|a|an|it|them|him|her|his|their|for|please|now|today|tomorrow|tonight)\b)[^\d]*\?$/i;
/** A question the way round answers. */
const HOW_TO =
  /^(?:how (?:do|can|could|would|should|to)|where (?:do|can|could|should)|what can you|are you able|is it possible|do you (?:support|have))\b/i;

interface Refusal {
  kind: RefusalKind;
  /** The agent's own "I can't": a no to a question is not worded so. */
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
  // "X isn't on file, so I can't say": what is missing comes first, so the refusal is about it.
  const reason = SO_NOT.exec(first);
  const [opening, ...tail] = (reason ? first.slice(reason.index).replace(/^,? so /i, "") : first)
    .split(/[,;]\s+(?:but|so|and|though|although|however|while)\s+|:\s+|;\s+/i)
    .map((one) => one.trim())
    .filter(Boolean);
  // To open with "I don't have X" is about data, whatever X is; further down it may be a remark.
  const lacks = opening !== undefined && HAS_NOT.test(opening) && !NO_LACK.test(opening);
  const kind = (opening && kindOf(opening)) || (lacks ? "no_data" : null);
  if (!opening || !kind || FOUND_NONE.test(opening)) return null;
  const nothingElse = [...tail, ...rest].every(
    (part) => !DELIVERED.test(part) && (kindOf(part) !== null || handsOff(part)),
  );
  if (!nothingElse) return null;
  return { kind: reason ? "no_data" : kind, own: !reason && CANNOT_ACT.test(opening) };
}

/** Whether a reply only refuses, whatever was asked: the cheap test before the ask is loaded. */
export const opensWithRefusal = (reply: string | null | undefined): boolean =>
  refusalOf(reply) !== null;

/** What the reply says of `ask` when it gives nothing else (see the top); null when it may answer it. */
export function readRefusal(
  reply: string | null | undefined,
  ask: string | null | undefined,
): RefusalKind | null {
  const refusal = ask ? refusalOf(reply) : null;
  if (!ask || !refusal) return null;
  const said = flat(ask);
  if (ABOUT_AGENT.test(said) || WHETHER_ABLE.test(said)) return null;
  const asked = said.replace(/^(?:(?:hi|hey|hello|ok|so|and|please|can you|could you)[, ]+)+/i, "");
  if (HOW_TO.test(asked) || WRITING.test(asked)) return null;
  if (!refusal.own && YES_NO.test(asked)) return null;
  return LOOKUP.test(asked) ? "no_data" : refusal.kind;
}
