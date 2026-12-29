import type { Playbook, PlaybookItem } from "../../types";

/**
 * The only ways that ACE changes a playbook: each edit is about one item. Nothing here writes a
 * playbook as a whole, so it cannot collapse into a short summary. Pure.
 */

export type PlaybookEdit =
  | { op: "add"; text: string }
  | { op: "count"; id: string; counter: "helpful" | "harmful" }
  | { op: "remove"; id: string };

/** The size limit. The playbook goes with each call of the agent and of the method. */
export const MAX_ITEMS = 80;
export const MAX_PLAYBOOK_BYTES = 10_000;
/** A longer text is not one lesson. */
export const MAX_LESSON_CHARS = 400;

/** `nextId` only grows, so the id of a removed item never comes back. */
export type EditedPlaybook = { playbook: Playbook; nextId: number };

/** An edit that does not fit (an unknown id, a lesson that is there, no room) changes nothing. */
export function applyEdit(state: EditedPlaybook, edit: PlaybookEdit): EditedPlaybook {
  const { playbook, nextId } = state;
  const { items } = playbook;
  if (edit.op === "add") {
    const text = oneLine(edit.text);
    if (!text || text.length > MAX_LESSON_CHARS) return state;
    if (items.some((item) => sameLesson(item.text, text))) return state;
    if (items.length >= MAX_ITEMS || bytesOf(items) + bytes(text) > MAX_PLAYBOOK_BYTES) {
      return state;
    }
    const item = { id: `ace-${nextId}`, text, helpful: 0, harmful: 0 };
    return { playbook: { items: [...items, item] }, nextId: nextId + 1 };
  }
  if (!items.some(({ id }) => id === edit.id)) return state;
  if (edit.op === "remove") {
    return { playbook: { items: items.filter(({ id }) => id !== edit.id) }, nextId };
  }
  const { id, counter } = edit;
  const counted = items.map((item) =>
    item.id === id ? { ...item, [counter]: item[counter] + 1 } : item,
  );
  return { playbook: { items: counted }, nextId };
}

export function applyEdits(state: EditedPlaybook, edits: readonly PlaybookEdit[]): EditedPlaybook {
  return edits.reduce(applyEdit, state);
}

/** The items that harmed more runs than they helped. */
export function removals({ items }: Playbook): PlaybookEdit[] {
  return items
    .filter(({ helpful, harmful }) => harmful > helpful)
    .map(({ id }) => ({ op: "remove", id }));
}

/** What the agent reads of a playbook: the counters are not in it. */
export function lessonsOf({ items }: Playbook): string[] {
  return items.map(({ text }) => text);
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
