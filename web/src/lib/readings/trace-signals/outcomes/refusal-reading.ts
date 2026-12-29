import { REFUSAL } from "@/lib/readings/trace-signals/self-corrections/phrases";

/**
 * What a reply that gives nothing says, in the turn's own words:
 *   cannot   the agent cannot do what was asked: "I can't book rentals: there's
 *            no rental tool connected. Purchasing handles them."
 *   no_data  it did not find, see or reach something: "I couldn't find the
 *            lease." The same words are the right answer to a search, or to an
 *            ask for what is missing, so nothing tells a failure from an answer.
 *   limited  a rule, a condition or a missing detail stops it: "I can't cancel
 *            orders that have already shipped.", "I can't send it yet. Which
 *            Bob?" The agent can do it, so no tool is missing.
 * Pure: text in, one closed word or null out. English only.
 *
 * None fails a task: "I can't" is right where no tool does it and false where
 * one does. A `cannot` names what the agent has no tool for, so it is read
 * narrowly, and all of these hold:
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

export type RefusalKind = "cannot" | "limited" | "no_data";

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

/** A right the agent does not have is a rule, not a missing tool. */
const NOT_ALLOWED =
  /\b(?:not allowed|not authori[sz]ed|not permitted)\b|\b(?:permissions?|rights?)\b/i;
/** What the act is bound to: which ones, when, over how much, or without what. */
const CONDITION =
  /\b(?:that|which|who)(?:'s|'ve|'re| is| are| has| have| was| were| you)\b|\b(?:already|until|unless|without|twice|outside(?! (?:of )?(?:what|my)\b))\b|\b(?:over|above|under|below|within|(?:more|less|fewer|later|earlier|older) than|after|before)\s+(?:an? )?[$\u20ac\u00a3]?\d|\bon (?:a |the )?(?:weekends?|(?:public |bank )?holidays?|(?:mon|tues|wednes|thurs|fri|satur|sun)days)\b/i;
/** Asks for the detail it lacks; "Please call the office." only sends the person elsewhere. */
const NEEDS_DETAIL =
  /\b(?:which|what|when|who|where|how many)\b(?!.*\belse\b).*\?$|\b(?:tell|send|give) me\b|\blet me know (?:which|what|when|who|where|how|the|your)\b|\bI(?:'ll| will)? need (?:the|your|to know|an?)\b|\bplease (?:tell|enter|provide|share|confirm|verify)\b/i;

/** Whether something the reply names stops the agent, and not a tool it lacks. */
const isLimited = (opening: string, rest: readonly string[]): boolean =>
  NOT_ALLOWED.test(opening) ||
  CONDITION.test(opening) ||
  rest.some((part) => NEEDS_DETAIL.test(part));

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
  /** The part that refuses, without what leads to it. */
  opening: string;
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
  const limited = kind === "cannot" && isLimited(opening, [...tail, ...rest]);
  return {
    kind: reason ? "no_data" : limited ? "limited" : kind,
    own: !reason && CANNOT_ACT.test(opening),
    opening,
  };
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

/**
 * The ability a reply says the agent is missing: an act of the closed list and
 * what it acts on, in lower case and in the singular ("I can't book equipment
 * rentals" is `book` + `equipment rental`).
 */
export interface MissingAbility {
  act: string;
  object: string;
  /** The reply named many of them ("rentals"). */
  plural: boolean;
}

/** Each act by its "-ing" form: "booking" is `book`, "scheduling" is `schedule`, "cancelling" is `cancel`. */
const ACT_OF_GERUND: ReadonlyMap<string, string> = new Map(
  ACTS.split("|")
    .filter((act) => /^[a-z]+$/.test(act))
    .concat("authorize", "authorise")
    .flatMap((act): [string, string][] => [
      [`${act}${act.slice(-1)}ing`, act],
      [`${act.replace(/e$/, "")}ing`, act],
      [`${act}ing`, act],
    ]),
);
const ACT_FIRST = new RegExp(String.raw`^(${ACTS})\b\s*(.*)$`, "i");
/** Where the act starts: after "I can't", after the missing tool, or at the start as an activity. */
const BEFORE_ACT =
  /^(?:,?\s*(?:but\s+)?I(?: (?:can't|cannot|can not|won't be able to)|(?: am|'m) (?:unable|not able|not set up|not allowed|not authori[sz]ed) to)(?: (?:actually|directly|currently|just|simply|also|yet|physically|personally))?|I (?:don't have|do not have|have no) (?:[\w'-]+ ){0,3}?(?:tools?|way|permissions?|rights?|ability|integration)(?: connected)? (?:for|of|to|that (?:can|could|would|lets me)))\s+/i;
/** An activity as the subject ends at its verb: "Booking rentals | isn't something I can do". */
const SUBJECT_END = /\s+(?:isn't|aren't|is|are|falls?|can't|cannot)\b.*$/i;

const PARTICLE = new Set(["off", "on", "up", "out", "down"]);
const DETERMINER = new Set(
  "a an the your my our his her their its this that these those any some new another other more all every each additional such".split(
    " ",
  ),
);
/** Whom an act is done for: "send you a copy". */
const PERSON = new Set("you me us him her them someone anyone people everyone".split(" "));
const POINTER = new Set("it that this those these them so one ones anything something".split(" "));
const NUMBER_WORD =
  /^(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|several|many|both|few)$/;
/** What ends the object: where, when, how and why say nothing about the ability. */
const OBJECT_END = new Set(
  (
    "with for to at in on from by through via into onto under over about against between during before after until till " +
    "without within because since as if when where while unless that which who whose so but then than " +
    "here there yet now today tomorrow tonight yesterday next last online myself yourself right either anymore again " +
    "is are was were isn't aren't can can't cannot have has " +
    "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december"
  ).split(" "),
);
const MAX_OBJECT_WORDS = 3;

const singular = (word: string): string =>
  /(?:ss|us|is|news)$/.test(word) || word.length < 4
    ? word
    : /[^aeiou]ies$/.test(word)
      ? word.replace(/ies$/, "y")
      : /(?:ss|x|ch|sh|zz)es$/.test(word)
        ? word.slice(0, -2)
        : word.replace(/s$/, "");

/**
 * What an act is on, as clean words, or null when there is no safe short name.
 * PRIVACY: this name leaves the reply it was read from, so anything that may
 * name a person, a place or a record is dropped or gives null: a word with a
 * capital, a digit or a sign is never kept, and a bare singular word ("email
 * maria") is a name as easily as a thing.
 */
function objectOf(text: string): { object: string; plural: boolean } | null {
  const [said = ""] = text.split(/[,.;:!?](?:\s|$)|[()"\u2013\u2014]/);
  const words = said.split(" ").filter(Boolean);
  if (words.length > 1 && PERSON.has(words[0] ?? "")) words.shift();
  const kept: string[] = [];
  let determined = false;
  for (const [index, word] of words.entries()) {
    if (DETERMINER.has(word) && kept.length === 0) {
      // "book that", "cancel this": it points at something said before.
      if (index === words.length - 1) return null;
      determined = true;
      continue;
    }
    if (word === "of" || word === "and" || word === "or" || word === "and/or") return null;
    if (OBJECT_END.has(word) || (/ly$/.test(word) && kept.length > 0)) break;
    if (POINTER.has(word)) return null;
    if (NUMBER_WORD.test(word) && kept.length === 0) continue;
    if (!/^[a-z]+(?:-[a-z]+)?$/.test(word)) {
      if (kept.length === 0) {
        determined ||= /'s$/.test(word);
        continue;
      }
      // A name or an id after the object ends it ("lifts Maria"), in the middle it hides the object.
      const after = words.slice(index + 1).find((one) => /^[a-z]/.test(one));
      if (after !== undefined && !OBJECT_END.has(after)) return null;
      break;
    }
    kept.push(word);
  }
  const head = kept.at(-1);
  if (!head || kept.length > MAX_OBJECT_WORDS) return null;
  const one = singular(head);
  const plural = one !== head;
  if (!plural && !determined) return null;
  return { object: [...kept.slice(0, -1), one].join(" "), plural };
}

/**
 * The ability a refusal says is missing; null when the reply does not only
 * refuse, points at the ask ("I can't do that"), or gives no name that is safe
 * to show (`objectOf`). Read only for a reply already known to refuse an act.
 */
export function missingAbilityOf(reply: string | null | undefined): MissingAbility | null {
  const refusal = refusalOf(reply);
  if (refusal?.kind !== "cannot") return null;
  const { opening } = refusal;
  const before = BEFORE_ACT.exec(opening);
  const said = before
    ? opening.slice(before[0].length)
    : opening.replace(/^(\w)/, (letter) => letter.toLowerCase()).replace(SUBJECT_END, "");
  const [verb = "", ...others] = said.split(" ");
  const gerund = ACT_OF_GERUND.get(verb.toLowerCase());
  const plain = before ? ACT_FIRST.exec(said) : null;
  const act = gerund ?? plain?.[1]?.toLowerCase();
  if (!act) return null;
  const rest = gerund ? others.join(" ") : (plain?.[2] ?? "");
  const [first = "", ...more] = rest.split(" ");
  const particle = PARTICLE.has(first) && more.length > 0;
  const on = objectOf(particle ? more.join(" ") : rest);
  return on && { act: particle ? `${act} ${first}` : act, ...on };
}
