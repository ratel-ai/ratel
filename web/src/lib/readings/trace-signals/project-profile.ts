/**
 * What content a project's traces hold (ADR-0020), read from the step types they show, with no
 * project kind. It replaces the project kind of ADR-0017 (who we watch: a chat, an agent host, a
 * tool server…), which guessed a category and let an admin correct it; the steps already say what
 * there is.
 *
 * - `text`: model calls (or SDK turns) carry the person's words.
 * - `partial`: some do.
 * - `structure_only`: model calls arrive with empty text, so capture looks off; worth saying.
 * - `none_by_design`: no model call at all (a tool server, a pipeline of plain steps): there is no
 *   message to capture, so nothing is asked for.
 *
 * Pure. `run-steps/content.ts` reads it from the setup facts every signal run stores, and
 * `profile-store.ts` hands it to the pages behind `runSteps`.
 */

export const CONTENT_KINDS = ["text", "structure_only", "none_by_design", "partial"] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];

/** What the pages read a project by, behind `runSteps`: the content its traces hold, no kind. */
export interface ReadProfile {
  content: ContentKind;
}

/** At or above this share of model calls with the person's words, the words are sent (`text`). */
export const PROFILE_TEXT_SHARE = 0.9;

/** Whether the words were turned off, so "not captured" is true. */
export function contentWasTurnedOff(profile: ReadProfile): boolean {
  return profile.content === "structure_only" || profile.content === "partial";
}

/** Whether signals that read words (asked again, intents from words, reply phrases) can be measured. */
export function wordsMeasurable(profile: ReadProfile): boolean {
  return profile.content === "text" || profile.content === "partial";
}
