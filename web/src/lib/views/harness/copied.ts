import { playbookSection, recordedSection, withoutPlaybook } from "./playbook";
import { servedIn } from "./recorded-prompt";
import { inCommon, wordsOf } from "./small-edit";
import { CLOSE_KEPT } from "./thresholds";
import type { Playbook } from "./types";

/**
 * Whether a recorded system prompt has the text that a person copied out of Ratel. A person often edits
 * a copy a little, so a close match counts too, and says that it is one. Pure.
 */
export type CopyMatch = { match: "exact" } | { match: "close"; text: string };

/** `before`: the text that the new one took the place of. The two share most of their words. */
export function promptCopy(
  system: string,
  { text, before }: { text: string; before: string },
): CopyMatch | null {
  // The longest one first: an old text can have the whole new one in it.
  const known = servedIn(
    system,
    [text, before].filter((one) => one.trim()),
  );
  if (known?.template === text) return { match: "exact" };
  const recorded = withoutPlaybook(system).trim();
  const [now, next, old] = [wordsOf(recorded), wordsOf(text), wordsOf(before)];
  const kept = inCommon(next, now);
  if (kept < next.length * CLOSE_KEPT) return null;
  const shared = inCommon(old, next);
  // The words that only the new text has must be there, for the most part: the rest proves nothing.
  if (kept < shared + (next.length - shared) / 2) return null;
  const alike = (a: readonly string[], common: number) => (2 * common) / (a.length + now.length);
  if (alike(next, kept) <= alike(old, inCommon(old, now))) return null;
  return { match: "close", text: recorded };
}

/** The lessons that only the new playbook has decide: the ones from before can be live for long. */
export function playbookCopy(
  system: string,
  { playbook, before }: { playbook: Playbook; before: Playbook | null },
): CopyMatch | null {
  const section = playbookSection(playbook)?.trimEnd();
  if (!section) return null;
  if (recordedSection(system) === section) return { match: "exact" };
  const recorded = plain(system);
  const old = new Set((before?.items ?? []).map(({ text }) => plain(text)));
  const lessons = playbook.items.map(({ text }) => plain(text));
  const fresh = lessons.filter((text) => !old.has(text));
  const isMostlyIn = (texts: readonly string[]) =>
    texts.filter((text) => hasLesson(recorded, text)).length >= texts.length * CLOSE_KEPT;
  return fresh.length > 0 && isMostlyIn(fresh) && isMostlyIn(lessons)
    ? { match: "close", text: system }
    : null;
}

function hasLesson(recorded: string, lesson: string): boolean {
  if (recorded.includes(lesson)) return true;
  const words = lesson.split(" ");
  // The lesson with an edited word: the text around its first or its last words has nearly all of it.
  for (const [piece, back] of [
    [words.slice(0, ANCHOR).join(" "), false],
    [words.slice(-ANCHOR).join(" "), true],
  ] as const) {
    const at = recorded.indexOf(piece);
    if (at < 0) continue;
    const room = lesson.length + ROOM_CHARS;
    const near = back
      ? recorded.slice(Math.max(0, at + piece.length - room), at + piece.length)
      : recorded.slice(at, at + room);
    if (inCommon(words, near.split(" ")) >= words.length * LESSON_KEPT) return true;
  }
  return false;
}

/** The words that find the place of an edited lesson, and the room that an edit can add. */
const ANCHOR = 3;
const ROOM_CHARS = 60;
/** A lesson is short, so one edited word is a larger share of it than in a prompt. */
const LESSON_KEPT = 0.8;

function plain(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}
