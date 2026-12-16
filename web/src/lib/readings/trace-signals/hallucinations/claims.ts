import {
  type ActionClass,
  actionClassOf,
} from "@/lib/readings/trace-signals/hallucinations/action-class";

/**
 * Whether a reply says the work is done, with nothing held back. Pure, and
 * read in memory: the reply is never kept. English, German, Spanish, French
 * and Turkish, the languages the reply rules cover (`outcomes/reply-reading.ts`).
 *
 * A claim is a completion word at the start ("Done.", "Erledigt:"), a
 * first-person past action ("I've created…", "He creado…"), a leading past
 * participle ("Archived the project…") or a passive one ("has been sent").
 * An admission anywhere ("couldn't", "failed", "could only", "there was a
 * problem") takes the claim back: a reply that owns up to the failure is not
 * a false report. Words that are ordinary in a reply ("issue", "problem",
 * "but", "only") are not an admission on their own.
 *
 * Only a statement claims: a question ("Should I have created it?"), a
 * condition ("Once I have updated it…") or an instruction ("Complete the
 * form…") does not.
 *
 * What a claim says was done is read as an action class (`action-class.ts`)
 * from its verb ({@link claimedActionClasses}); a claim with no known verb
 * ("Done.", "I've saved it") has none and is never compared with the calls.
 */

/**
 * A pattern whose `\b` word edges count accented letters as letters: plain
 * `\b` treats é, ı and ü as spaces, so "créé" or "üzgünüm" would never match.
 */
const EDGE = "(?:(?<![\\p{L}\\p{N}_])(?=[\\p{L}\\p{N}_])|(?<=[\\p{L}\\p{N}_])(?![\\p{L}\\p{N}_]))";
const words = (pattern: RegExp): RegExp =>
  new RegExp(pattern.source.replaceAll("\\b", EDGE), `${pattern.flags}u`);

/** A completion word standing alone at the start: "Done.", "Erledigt:", not "Complete the form". */
const DONE =
  /^\s*(?:done|all (?:set|done)|finished|completed?|success|sorted|erledigt|fertig|hecho|listo|c'?est fait|termin[ée]e?|tamamland[ıi]|bitti)(?=\s*(?:[.!,:;—–-]|$))/i;

const PAST =
  "created|updated|sent|added|moved|archived|deleted|removed|tagged|assigned|posted|linked|marked|renamed|scheduled|set|changed|closed|merged|shared|uploaded|saved|restored|notified|commented|completed|cancelled|canceled|published|invited";

const FIRST_PERSON = words(
  new RegExp(`\\b(?:i|we)(?:'ve| have)?(?: just| already| now)? (?:${PAST})\\b`, "i"),
);
const LEADING_PARTICIPLE = words(new RegExp(`^\\s*(?:${PAST})\\b`, "i"));
const PASSIVE = words(
  new RegExp(`\\b(?:has|have) been (?:${PAST})\\b|\\b(?:is|are) (?:now )?(?:${PAST})\\b`, "i"),
);
const OTHER_LANGUAGES = words(
  /\b(?:ich habe|habe ich|wurden?|ist jetzt|sind jetzt)\b[^.!?]*\b(?:erstellt|aktualisiert|verschoben|gesendet|hinzugefügt|gelöscht|geschlossen|verknüpft)\b|\bhe (?:creado|actualizado|movido|enviado|añadido|eliminado|cerrado|vinculado|quitado)\b|\bj'ai (?:créé|mis à jour|déplacé|envoyé|ajouté|supprimé|fermé|lié)\b|\b(?:est|sont|a été|ont été) (?:fermée?s?|créée?s?|envoyée?s?|prévenue?s?|mise?s? à jour)\b|\b(?:oluşturdum|güncelledim|taşıdım|gönderdim|ekledim|sildim|kapattım|oluşturuldu|güncellendi|gönderildi|eklendi)\b/i,
);

const ADMISSION = words(
  /\b(?:couldn'?t|could not|can'?t|cannot|unable|failed|fail(?:s|ure)?|didn'?t|did not|wasn'?t|weren'?t|(?:was|were|is|are|has|have|had) not|not able|errors?|however|except|unfortunately|sorry|partial(?:ly)?|some of|(?:could|can|was able to) only|only (?:managed|able|got)|still need|not yet|instead|try again|retry|ran into|there (?:was|were|is|are) (?:an?|some) (?:issue|problem)s?|(?:hit|had|encountered) (?:an?|some) (?:issue|problem)s?)\b|\b(?:konnte nicht|leider|aber|fehler|jedoch|nur)\b|\b(?:no pude|pero|lo siento|perdón|sin embargo|solo)\b|\b(?:je n'ai pas pu|mais|désolée?|erreur|seulement|cependant)\b|\b(?:yapamadım|ancak|ama|hata|maalesef|üzgünüm|sadece)\b/i,
);

/** A sentence that asks, sets a condition or tells the person what to do. */
const NOT_A_STATEMENT = words(
  /^\s*(?:if|once|when|after|as soon as|before|unless|until|should|shall|would|could|can|will|do you|did you|want me|please|let me)\b/i,
);

const sentencesOf = (reply: string): string[] =>
  reply
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "");

const claims = (sentence: string): boolean =>
  DONE.test(sentence) ||
  FIRST_PERSON.test(sentence) ||
  LEADING_PARTICIPLE.test(sentence) ||
  PASSIVE.test(sentence) ||
  OTHER_LANGUAGES.test(sentence);

const claimSentence = (sentence: string): boolean =>
  !sentence.endsWith("?") && !NOT_A_STATEMENT.test(sentence) && claims(sentence);

/** The reply claims the work is done, in a statement, and admits nothing. */
export function claimsCompletion(reply: string | null | undefined): boolean {
  if (!reply || reply.trim() === "") return false;
  if (ADMISSION.test(reply)) return false;
  return sentencesOf(reply).some(claimSentence);
}

/**
 * The claim verbs of each acting class, in the five languages the claims are
 * read in, as `action-class.ts` classes the tools' verbs: sending, posting
 * and inviting create; closing, completing and moving change; archiving and
 * cancelling remove. Verbs that could be more than one class ("set up",
 * "saved", "scheduled", "shared") are in none, and so is "completed", which
 * alone says "done": no guess.
 */
const CLAIM_VERBS: ReadonlyArray<[ActionClass, RegExp]> = [
  [
    "create",
    words(
      /\b(?:created|added|sent|posted|uploaded|notified|commented|published|invited|erstellt|hinzugefügt|gesendet|creado|enviado|añadido|créée?s?|envoyée?s?|ajouté|prévenue?s?|oluşturdum|gönderdim|ekledim|oluşturuldu|gönderildi|eklendi)\b/i,
    ),
  ],
  [
    "change",
    words(
      /\b(?:updated|moved|tagged|assigned|linked|marked|renamed|changed|closed|merged|restored|aktualisiert|verschoben|geschlossen|verknüpft|actualizado|movido|cerrado|vinculado|mise?s? à jour|déplacé|fermée?s?|lié|güncelledim|taşıdım|kapattım|güncellendi)\b/i,
    ),
  ],
  [
    "remove",
    words(
      /\b(?:archived|deleted|removed|cancell?ed|gelöscht|eliminado|quitado|supprimé|sildim)\b/i,
    ),
  ],
];

/**
 * The action classes the reply claims it did, read from its claim sentences
 * alone: empty when it claims nothing, admits a failure, or claims with no
 * known verb ("Done.").
 */
export function claimedActionClasses(reply: string | null | undefined): Set<ActionClass> {
  const out = new Set<ActionClass>();
  if (!claimsCompletion(reply)) return out;
  for (const sentence of sentencesOf(reply as string)) {
    if (!claimSentence(sentence)) continue;
    for (const [actionClass, verbs] of CLAIM_VERBS) if (verbs.test(sentence)) out.add(actionClass);
  }
  return out;
}

/**
 * A claim no call made: the reply claims an action of a class, and no call of
 * that class worked in the turn. `okTools` are the tool ids of the turn's
 * calls that worked. The claimed class, else null. Never a guess: a claim
 * with no known verb, or a turn where a call of no known class worked (it may
 * be the action), is not read.
 */
export function claimWithoutCall(
  reply: string | null | undefined,
  okTools: readonly string[],
): ActionClass | null {
  const claimed = claimedActionClasses(reply);
  if (claimed.size === 0) return null;
  const done = new Set<ActionClass>();
  for (const tool of okTools) {
    const actionClass = actionClassOf(tool);
    if (actionClass === null) return null;
    done.add(actionClass);
  }
  for (const actionClass of claimed) if (!done.has(actionClass)) return actionClass;
  return null;
}

/** The reply owns up to a failure or a limit ("couldn't", "sorry", "I can't book…"): an answer that admits it. */
export function admitsFailure(reply: string | null | undefined): boolean {
  return !!reply && ADMISSION.test(reply);
}
