/**
 * The edge of a tucked-away floating agent: the thin line that stays at the bottom of the window
 * after Hide. What it looks like and what it says are decided here, in one place, so a new way to
 * tell the member about a card changes this file and not the component.
 */

export type EdgeTone = "quiet" | "accent";

export type EdgeLook = {
  /** Quiet with nothing waiting; the accent while cards wait for the member. */
  tone: EdgeTone;
  /** The waiting cards as the edge shows them; null when none waits. */
  count: string | null;
  /** What the bubble says beside the key on hover; null when it shows the key alone. */
  say: string | null;
  /** The edge button's accessible name. */
  label: string;
};

/** The first-hide hint, in three parts: the key is drawn as a key. */
export type HideHint = { before: string; key: string | null; after: string };

/** The cards and the widget at one moment: `loaded` once the member's cards were read. */
export type EdgeMoment = { cards: number; tucked: boolean; loaded: boolean };

/** Over this count the edge says "9+". */
const COUNT_MAX = 9;
/** The first-hide hint shows once in this browser. */
export const HIDE_HINT_KEY = "ratel:agent:tuck-hint-seen";

/** How the edge looks: the waiting cards turn it to the accent, with their count. */
export function edgeLook({
  cards,
  modKey,
}: {
  cards: number;
  /** "⌘" or "Ctrl+"; null until the page knows the platform. */
  modKey: string | null;
}): EdgeLook {
  const key = modKey ? ` (${modKey}E)` : "";
  if (cards <= 0) return { tone: "quiet", count: null, say: null, label: `Show the agent${key}` };
  const waits = cards === 1 ? "1 card waits" : `${cards} cards wait`;
  return {
    tone: "accent",
    count: cards > COUNT_MAX ? `${COUNT_MAX}+` : String(cards),
    say: waits,
    label: `Show the agent, ${waits}${key}`,
  };
}

/**
 * Whether the edge rises once now: a new card landed while the widget stayed tucked away. Never
 * on the change that tucks or shows the widget, and never on the first read of the cards.
 */
export function edgeRises(before: EdgeMoment, now: EdgeMoment): boolean {
  return before.loaded && before.tucked && now.tucked && now.cards > before.cards;
}

/** What the first hide says: the key that shows the widget again, or the tap on a touch screen. */
export function hideHint({ touch, modKey }: { touch: boolean; modKey: string | null }): HideHint {
  if (touch) return { before: "Tap the line to show it again", key: null, after: "" };
  return { before: "Press", key: `${modKey ?? "⌘"}E`, after: "to show it again" };
}

/** Where the tucked state is kept: one key per member, for all their projects. Null: not kept. */
export function tuckedKey(userId: string | null): string | null {
  return userId ? `ratel:agent:tucked:${userId}` : null;
}
