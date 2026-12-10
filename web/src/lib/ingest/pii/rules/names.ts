import { type PiiRule, SHAPED, secondGroup } from "@/lib/ingest/pii/rules/rule";

/**
 * A name in free text, only where the writer says it is one: "my name is Ana Rios", "me llamo
 * Lucía", "ich heiße Jonas Weber". Only phrases that introduce a name and nothing else; "I am",
 * "soy" and "je suis" introduce a job or a mood as often, so a name after them stays readable.
 *
 * The name is one to three words, each with a capital letter first; `de`, `van` and the like may
 * stand between them. Only the name is masked: "my name is [NAME]".
 */

/** The phrases, lower case: each letter matches either case. */
const PHRASES = [
  "my name is",
  "my name's",
  "call me",
  "me llamo",
  "mi nombre es",
  "mi chiamo",
  "il mio nome è",
  "meu nome é",
  "me chamo",
  "ich heiße",
  "ich heisse",
  "mein name ist",
  "je m'appelle",
  "mon nom est",
];

/** A letter of either case, a run of spaces, and either apostrophe. */
function anyCase(phrase: string): string {
  return [...phrase]
    .map((char) => {
      if (char === " ") return "\\s+";
      if (char === "'" || char === "’") return "['’]";
      const upper = char.toUpperCase();
      return upper === char ? char : `[${char}${upper}]`;
    })
    .join("");
}

/** `Ana`, `Núñez`, `O'Brien`, `Jean-Luc`. */
const WORD = "\\p{Lu}(?:\\p{Ll}+|['’]\\p{Lu}\\p{Ll}+)(?:-\\p{Lu}\\p{Ll}+)*";
const PARTICLE = "(?:de|del|della|di|da|do|dos|das|van|von|der|den|la|le|du|y)";
const NAME = `${WORD}(?:\\s(?:${PARTICLE}\\s){0,2}${WORD}){0,2}`;

/** Words with a capital that follow "call me" and are no name. */
const NOT_A_NAME = new Set([
  "Back",
  "Later",
  "Now",
  "Today",
  "Tomorrow",
  "Tonight",
  "Asap",
  "Anytime",
  "Please",
  "Maybe",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
]);

export const NAME_RULES: readonly PiiRule[] = [
  {
    id: "NAME_INTRO",
    type: "PERSON_NAME",
    re: new RegExp(
      `(?<![\\p{L}\\p{N}])((?:${PHRASES.map(anyCase).join("|")})(?:\\s+|\\s*[:,]\\s*))(${NAME})(?![\\p{L}\\p{N}])`,
      "gu",
    ),
    range: secondGroup,
    validate: (name) => !NOT_A_NAME.has(name.split(/\s/)[0] ?? ""),
    confidence: SHAPED,
  },
];
