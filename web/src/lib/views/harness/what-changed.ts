/** What a trained text says that the old one did not, sentence by sentence. Pure. */

export type TextChanges = {
  /** One line in plain words. */
  summary: string;
  /** The first ones, new sentences before the ones that are gone. */
  items: Array<{ type: "add" | "del"; text: string }>;
  /** The changes that `items` leaves out. */
  more: number;
};

const ITEMS_SHOWN = 6;
/** The removed sentences that the list keeps a place for. */
const REMOVED_SHOWN = 2;

export function promptChanges(before: string, after: string): TextChanges {
  return changesOf(sentencesOf(before), sentencesOf(after), ["sentence", "sentences"]);
}

/** Lessons are whole: one with another text is a new lesson. */
export function lessonChanges(before: readonly string[], after: readonly string[]): TextChanges {
  return changesOf(before, after, ["lesson", "lessons"]);
}

function changesOf(
  before: readonly string[],
  after: readonly string[],
  names: readonly [string, string],
): TextChanges {
  const [old, now] = [new Set(before), new Set(after)];
  const added = [...now].filter((text) => !old.has(text));
  const removed = [...old].filter((text) => !now.has(text));
  const kept = now.size - added.length;
  const count = (value: number, adjective = "") =>
    `${value}${adjective} ${value === 1 ? names[0] : names[1]}`;
  const parts = [
    ...(added.length > 0 ? [count(added.length, " new")] : []),
    ...(removed.length > 0 ? [`${count(removed.length)} taken out`] : []),
    ...(kept > 0 ? [`${count(kept)} kept`] : []),
  ];
  const shownRemoved = removed.slice(0, Math.max(REMOVED_SHOWN, ITEMS_SHOWN - added.length));
  const shownAdded = added.slice(0, ITEMS_SHOWN - Math.min(shownRemoved.length, REMOVED_SHOWN));
  const items = [
    ...shownAdded.map((text) => ({ type: "add" as const, text })),
    ...shownRemoved.map((text) => ({ type: "del" as const, text })),
  ].slice(0, ITEMS_SHOWN);
  return {
    summary:
      added.length + removed.length === 0
        ? "Only the layout of the text changed."
        : `${parts.join(", ")}.`,
    items,
    more: added.length + removed.length - items.length,
  };
}

/** A line can hold a whole prompt, so a line is cut in sentences. The Markdown marks do not count. */
function sentencesOf(text: string): string[] {
  return text
    .split("\n")
    .flatMap((line) => line.replace(/^\s*(?:#{1,6}|[-*+]|\d+[.)])\s+/, "").split(/(?<=[.!?])\s+/))
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}
