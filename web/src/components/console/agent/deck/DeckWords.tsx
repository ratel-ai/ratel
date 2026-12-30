"use client";

import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { AgentCardDetails, originText } from "../AgentCardDetails";

/**
 * Beside a card with only text: where it comes from and its reason in large type, or its own words
 * when it gives no reason. The call that its accept runs stands under them.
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
  return (
    <section aria-label={`More of ${card.title}`} className="card-deck-words">
      <p className="card-deck-words-large">{card.why ?? card.summary}</p>
      {card.action || cut.title || (cut.summary && card.why) ? (
        <AgentCardDetails
          id={`${card.id}-words`}
          projectId={projectId}
          card={{ ...card, why: null, origin: null }}
          title={cut.title}
          summary={cut.summary && card.why !== null}
        />
      ) : null}
      {origin ? <p className="text-ui text-fg-subtle">{origin}</p> : null}
    </section>
  );
}
