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

/** The reply's last sentence: what the person was left with. */
export function lastSentence(reply: string): string {
  const text = reply.replace(/\s+/g, " ").trim();
  // Split after a sentence's end mark; the Spanish ¿ opens a sentence of its own.
  const parts = text
    .split(/(?<=[.!?？؟。])\s+|(?=¿)/u)
    .map((part) => part.trim())
    .filter((part) => /[\p{L}\p{N}]/u.test(part));
  return parts.at(-1) ?? "";
}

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

/** More text than this before the question, and the reply gave an answer first. */
export const ASK_ONLY_MAX_CHARS = 240;

/**
 * Whether the reply is the question and little else: a sentence or two that
 * lead up to it ("I found two accounts. Which one?"). A long reply that ends
 * by asking what to do next gave its answer already.
 */
export function onlyAsks(reply: string): boolean {
  const text = reply.replace(/\s+/g, " ").trim();
  return text.length - lastSentence(text).length <= ASK_ONLY_MAX_CHARS;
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
