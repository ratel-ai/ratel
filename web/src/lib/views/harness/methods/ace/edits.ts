import type { Playbook, PlaybookItem } from "../../types";

/**
 * The only way that ACE changes a playbook: it adds one item for each new lesson. Nothing here writes
 * a playbook as a whole, so it cannot collapse into a short summary. Pure.
 */

/** The size limit. The playbook goes with each call of the agent and of the method. */
export const MAX_ITEMS = 80;
export const MAX_PLAYBOOK_BYTES = 10_000;
/** A longer text is not one lesson. */
export const MAX_LESSON_CHARS = 400;

/** A lesson that does not fit (it is there already, it is too long, there is no room) is left out. */
export function addLessons(playbook: Playbook, lessons: readonly string[]): Playbook {
  const items = [...playbook.items];
  for (const lesson of lessons) {
    const text = oneLine(lesson);
    if (!text || text.length > MAX_LESSON_CHARS) continue;
    if (items.some((item) => sameLesson(item.text, text))) continue;
    if (items.length >= MAX_ITEMS || bytesOf(items) + bytes(text) > MAX_PLAYBOOK_BYTES) continue;
    items.push({ id: newId(items), text, helpful: 0, harmful: 0 });
  }
  return { items };
}

/** No item is ever removed, so its place is a new id, unless a live playbook numbered them in another way. */
function newId(items: readonly PlaybookItem[]): string {
  let place = items.length + 1;
  while (items.some(({ id }) => id === `ace-${place}`)) place += 1;
  return `ace-${place}`;
}

function sameLesson(left: string, right: string): boolean {
  const words = (text: string) =>
    text
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.join(" ") ?? text;
  return words(left) === words(right);
}

function oneLine(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

function bytesOf(items: readonly PlaybookItem[]): number {
  return items.reduce((sum, { text }) => sum + bytes(text), 0);
}

function bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}
