"use client";

import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { AgentCardDetails, originText } from "../AgentCardDetails";

/**
 * Beside a card with only text: its reason in large type, where it comes from, and the call that its
 * accept runs. Nothing when the card itself says all that there is.
 */
export function DeckWords({
  projectId,
  card,
  cut,
}: {
  projectId: string;
  card: NeedsYouCard;
  /** What does not fit on the card. */
  cut: { title: boolean; summary: boolean };
}) {
  const origin = originText(card.origin);
  const more = Boolean(card.action) || cut.title || cut.summary;
  if (!card.why && !more && !origin) return null;
  return (
    <section aria-label={`More of ${card.title}`} className="card-deck-words">
      {card.why ? <p className="card-deck-words-large">{card.why}</p> : null}
      {more ? (
        <AgentCardDetails
          id={`${card.id}-words`}
          projectId={projectId}
          card={{ ...card, why: null, origin: null }}
          title={cut.title}
          summary={cut.summary}
        />
      ) : null}
      {origin ? <p className="text-ui text-fg-subtle">{origin}</p> : null}
    </section>
  );
}
