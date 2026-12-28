import type {
  OutcomeAsk,
  OutcomeQuestion,
  OutcomeVerdict,
} from "@/lib/readings/trace-signals/outcomes/ask";
import {
  clip,
  OUTCOME_MAX_REPLY_CHARS,
} from "@/lib/readings/trace-signals/outcomes/question-content";

/**
 * Whether the agent's last reply ends by asking the person for something it
 * needs to go on: an answer, a choice, a detail or a confirmation ("Which
 * account do you mean?", "Please send your order number."). A session that
 * ends on such a reply left its task open (`abandoned`).
 *
 * Two readers, the same as the reply reading (`reply-reading.ts`):
 *   - rules (`openQuestionByRule`), no model, in English and the languages
 *     the reply rules cover (Turkish, Spanish, German). They read the reply's
 *     last sentence only: a question earlier in the reply is rhetorical or
 *     answered by what follows it. A closing offer ("Anything else?") is not
 *     a question the task waits on. A plain question the rules cannot place
 *     ("Do you want it as a PDF too?") is left to the model;
 *   - the open-question question (`OPEN_QUESTION`), where the model layer is
 *     on, for the replies the rules left open. Below
 *     `OPEN_QUESTION_MIN_PROBABILITY` its yes counts as no.
 *
 * PRIVACY: the reply is read in memory and dropped; only the cause is kept.
 */

/** What the rules make of a reply's end. */
export type OpenQuestionRule = "question" | "not_question";

/** A polite closing offer: the work is done, and the question does not hold the task. */
const CLOSING =
  /\b(anything else|something else|any other (?:questions?|help)|let me know if (?:you|there)|hope (?:this|that) helps|happy to help|feel free to)\b|başka bir (?:şey|konu)|başka (?:bir )?sorunuz|yardımcı olabileceğim başka|algo más|otra cosa|alguna otra (?:pregunta|duda)|noch etwas|sonst noch|weitere fragen|kann ich (?:ihnen|dir) noch/i;

/** A request for a detail, a choice or a confirmation: the agent waits on it, with or without a question mark. */
const ASKS_FOR =
  /\b(please (?:confirm|clarify|specify|provide|share|send|tell me|let me know (?:which|what|whether|if|how|when|where))|let me know (?:which|what|whether|how|when|where)|i need (?:your|the|to know)|could you (?:please )?(?:confirm|clarify|specify|provide|share|send|tell)|can you (?:please )?(?:confirm|clarify|specify|provide|share|send|tell)|lütfen [^.?!]*?(?:belirt|paylaş|onayla|gönder|ilet)\p{L}*|(?:belirtebilir|paylaşabilir|onaylayabilir|gönderebilir|iletebilir) misiniz|podr[ií]as? (?:confirmar|indicar|decirme|compartir|enviar|especificar)|puede(?:s)? (?:confirmar|indicarme|decirme|compartir|enviar)|por favor,? (?:confirm|indic|especific|proporcion|comparte|envía|dime)\p{L}*|(?:könnten|können) sie [^.?!]*?(?:bestätigen|angeben|mitteilen|sagen|nennen|schicken)|kannst du [^.?!]*?(?:bestätigen|angeben|sagen|nennen|schicken)|bitte (?:bestätigen|geben sie|teilen sie|nennen sie|schicken sie|sag mir|senden sie)\b)/iu;

/** A question that asks the person to choose or to say what they meant. Read only before a question mark. */
const CLARIFIES =
  /\b(which|what(?:'s| is| are) (?:your|the)|do you mean|did you mean|shall i|should i|would you prefer|is (?:it|this|that) the)\b|hangi|ne(?:yi)? (?:demek|kastediyorsunuz)| yoksa |cuál|qué (?:\p{L}+ )?(?:prefieres|prefiere|quieres decir)|te refieres|se refiere|¿(?:debo|quieres que|prefieres)|welche[nmrs]?\b|meinen sie|meinst du|soll ich|möchten sie lieber/iu;

/** A question mark at the end of a sentence, in the scripts the rules read. */
const QUESTION_END = /[?？؟]\s*["'”’)\]]*\s*$/u;

/** The reply's sentences, split after their end mark; the Spanish ¿ opens a sentence of its own. */
const sentencesOf = (reply: string): string[] =>
  reply
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?？؟。])\s+|(?=¿)/u)
    .map((part) => part.trim())
    .filter((part) => /[\p{L}\p{N}]/u.test(part));

/** The reply's last sentence: what the person was left with. */
export const lastSentence = (reply: string): string => sentencesOf(reply).at(-1) ?? "";

/**
 * What the reply's end says by rule: `question` when it asks the person for
 * something the agent needs, `not_question` when it does not (no question, or
 * a closing offer), null when it ends on a question the rules cannot place.
 */
export function openQuestionByRule(reply: string | null | undefined): OpenQuestionRule | null {
  const last = lastSentence(reply ?? "");
  if (last === "") return "not_question";
  if (CLOSING.test(last)) return "not_question";
  if (ASKS_FOR.test(last)) return "question";
  if (!QUESTION_END.test(last)) return "not_question";
  if (CLARIFIES.test(last)) return "question";
  return null;
}

/** A question that offers a next step: the agent waits on nothing it needs. "Do you want A or B?" does. */
const OFFER =
  /\b(?:shall i|should i|(?:want|like) me to|may i|soll ich|möchten sie, dass ich)\b|\b(?:would you like|do you want)\b(?!.*\bor\b)|¿(?:debo|quieres que)|(?:ister misiniz|\p{L}+(?:ayım|eyim) mı)/iu;

/** The acts an agent says it is about to do, before it asks what it needs. */
const ACT = "(?:help|do|look|check|find|book|set|get|start|send|cancel|change|update|create|need)";
/** What an agent says on the way to its question, which answers nothing. */
const LEAD_IN: readonly RegExp[] = [
  // "Sure.", "Thanks for the details.", "Of course, let me help you with that."
  /^(?:sure|of course|certainly|absolutely|no problem|okay|ok|great|got it|thanks|thank you|hi|hello|hey|sorry|happy to help|glad to help)(?:[, ]+(?:there|for|to|with|about|that|i can|i'll|let me|let's|we can|happy|glad|no problem)\b[^.!?\d]{0,60})?[.!:]?$/iu,
  /^(?:elbette|tabii|merhaba|claro|por supuesto|hola|gerne|natürlich|hallo)(?:,? \p{L}+)?[.!:]?$/iu,
  new RegExp(
    `^(?:i can|i could|i'll|i will|i'd be happy to|i'm happy to|before i) ${ACT}\\b[^.!?\\d]{0,100}[.!:]?$`,
    "iu",
  ),
  // "To cancel it I need one more thing."
  /^(?:to \p{L}+\b[^.!?\d]{0,60},? )?i(?:'ll)? (?:just |only )?need\b[^.!?\d]{0,80}[.!:]?$/iu,
];

/**
 * Whether the reply is its question and nothing else: every sentence before it
 * is a greeting, a "sure, I can" or another question. Anything else may be the
 * answer ("Refunds take 5 days. Which order is it?"), and an offer of a next
 * step comes after one.
 */
export function onlyAsks(reply: string): boolean {
  const last = lastSentence(reply);
  if (OFFER.test(last)) return false;
  return sentencesOf(reply)
    .slice(0, -1)
    .every((part) => QUESTION_END.test(part) || LEAD_IN.some((lead) => lead.test(part)));
}

/** Below this, the model's yes reads as no: a task is never called open on a guess. */
export const OPEN_QUESTION_MIN_PROBABILITY = 0.8;

export const OPEN_QUESTION: OutcomeQuestion = {
  id: "open_question",
  version: 1,
  kind: "yesno",
  instructions:
    "An AI agent sent the reply below, and the person sent nothing after it. Does the reply end by asking the person for something the agent needs before it can go on: an answer, a choice, a missing detail or a confirmation? A polite offer of more help, or a question the reply answers itself, is not.",
};

export const openQuestionAskKey = (turnId: string): string => `${turnId}:${OPEN_QUESTION.id}`;

/** The open-question question about one turn's last reply. */
export function openQuestionAsk(turnId: string, reply: string): OutcomeAsk {
  return {
    key: openQuestionAskKey(turnId),
    question: OPEN_QUESTION,
    content: `The agent's reply: ${clip(reply, OUTCOME_MAX_REPLY_CHARS)}`,
  };
}

/** The model's answer read back: true only for a sure yes. */
export function openQuestionOf(verdict: OutcomeVerdict | undefined): boolean {
  return (
    verdict?.answer === "yes" &&
    (verdict.probability === null || verdict.probability >= OPEN_QUESTION_MIN_PROBABILITY)
  );
}
