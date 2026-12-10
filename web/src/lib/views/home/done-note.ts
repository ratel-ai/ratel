import type { PageEffect } from "./effects";
import type { NeedsYouCard } from "./needs-you";

/**
 * What an Accept or an Ok came to, in a few words over the Overview's cards (`overviewSetup`), so
 * the member sees what happened: "Alert created", "Applied", "Accepted, applying", "Marked as
 * read". With what it touched, to light up on the page, and the card's thread. Null for a card
 * still open or refused. Pure.
 */

export interface DoneNote {
  kind: "applied" | "applying" | "read";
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
  card: Pick<NeedsYouCard, "title" | "status" | "outcome" | "threadHref" | "effects">,
): DoneNote | null {
  const base = { title: card.title, effects: card.effects, href: card.threadHref };
  if (card.status === "acknowledged") return { kind: "read", word: "Marked as read", ...base };
  if (card.outcome !== "accepted") return null;
  if (card.status === "applying") return { kind: "applying", word: "Accepted, applying", ...base };
  if (card.status !== "resolved") return null;
  const alert = card.effects.find((effect) => effect.entity.startsWith("alert:"));
  return { kind: "applied", word: alert ? ALERT_WORD[alert.change] : "Applied", ...base };
}
