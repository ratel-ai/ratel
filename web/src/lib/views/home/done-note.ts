import { isFixHandoff, isFixPublish } from "@/lib/views/fix-requests/handoff";
import type { PageEffect } from "./effects";
import type { NeedsYouCard } from "./needs-you";

/**
 * What an Accept or an Ok came to, in a few words over the Overview's cards, so the member sees
 * what happened: "Alert created", "Applied", "Accepted, applying", "Marked as read", or "Sent to
 * your coding agent" for a fix's hand-off (Ratel applies nothing), "Published as vN" for an
 * Approve & publish. With what it touched, to light
 * up on the page, and the card's thread. Null for a card still open or refused. Pure.
 */

export interface DoneNote {
  kind: "applied" | "applying" | "handed_off" | "read";
  word: string;
  title: string;
  effects: PageEffect[];
  href: string;
}

const ALERT_WORD: Record<PageEffect["change"], string> = {
  created: "Alert created",
  updated: "Alert changed",
  resolved: "Alert removed",
  mentioned: "Applied",
};

export function doneNote(
  card: Pick<NeedsYouCard, "title" | "status" | "outcome" | "threadHref" | "effects" | "action"> &
    Partial<Pick<NeedsYouCard, "published">>,
): DoneNote | null {
  // A card of Ratel's own has no thread and nothing applied.
  if (card.threadHref === null) return null;
  const base = { title: card.title, effects: card.effects, href: card.threadHref };
  if (card.status === "acknowledged") return { kind: "read", word: "Marked as read", ...base };
  if (card.outcome !== "accepted") return null;
  if (isFixHandoff(card.action) && (card.status === "applying" || card.status === "resolved")) {
    return { kind: "handed_off", word: "Sent to your coding agent", ...base };
  }
  if (card.status === "applying") {
    const word = isFixPublish(card.action) ? "Approved, publishing" : "Accepted, applying";
    return { kind: "applying", word, ...base };
  }
  if (card.status !== "resolved") return null;
  if (card.published)
    return { kind: "applied", word: `Published as v${card.published.version}`, ...base };
  const alert = card.effects.find((effect) => effect.entity.startsWith("alert:"));
  return { kind: "applied", word: alert ? ALERT_WORD[alert.change] : "Applied", ...base };
}

/** The note in one word, for the seal on the card: "Alert created" is "Created". */
export function sealWord({ word }: Pick<DoneNote, "word">): string {
  if (word === "Marked as read") return "Read";
  const said = word.replace(/^Alert /, "").match(/^\w+/)?.[0] ?? word;
  return said.charAt(0).toUpperCase() + said.slice(1);
}
