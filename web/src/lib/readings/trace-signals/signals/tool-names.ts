/**
 * What a tool's name says about how it is used, read by the detectors that must
 * not blame a tool for doing what it is built to do. Kept apart from the
 * detectors so `turn-facts.ts` and `detect-health.ts` both read it without an
 * import cycle.
 */

/**
 * Words of a tool id that name a wait: for time (`wait_for_chat`,
 * `poll_status`), or for a person, in the languages agents are built in
 * (`attendi_utente`, `esperar_respuesta`), or for their approval.
 */
const WAIT_WORDS: ReadonlySet<string> = new Set([
  "wait",
  "waits",
  "waiting",
  "poll",
  "polling",
  "sleep",
  // Italian, Spanish and Portuguese, French, German.
  "attendi",
  "attendere",
  "aspetta",
  "aspettare",
  "espera",
  "esperar",
  "aguarda",
  "aguardar",
  "attendre",
  "warte",
  "warten",
  // A person's answer or sign-off.
  "approval",
  "approve",
  "confirm",
  "confirmation",
  "human",
]);
/** Word pairs that ask a person: `ask_user`, `AskUserQuestion`. */
const ASK_WORDS: ReadonlySet<string> = new Set(["user", "question", "human"]);
/** Tools that hand the work to a sub-agent: its time is the sub-agent working, not a tool being slow. */
const DELEGATION_NAMES: ReadonlySet<string> = new Set(["Agent", "Task"]);
const DELEGATION_WORDS: ReadonlySet<string> = new Set(["subagent", "delegate", "delegation"]);

/** A tool id's lower-case words, split on separators and camelCase. */
function wordsOf(toolId: string): string[] {
  return toolId
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "");
}

/** Whether a tool id names a wait for time or a person, or a hand-off to a sub-agent. */
export function waitsByName(toolId: string): boolean {
  if (DELEGATION_NAMES.has(toolId)) return true;
  const words = wordsOf(toolId);
  return words.some(
    (word, i) =>
      WAIT_WORDS.has(word) ||
      DELEGATION_WORDS.has(word) ||
      (word === "ask" && ASK_WORDS.has(words[i + 1] ?? "")) ||
      (word === "sub" && words[i + 1] === "agent") ||
      (word === "invoke" && words[i + 1] === "agent"),
  );
}
