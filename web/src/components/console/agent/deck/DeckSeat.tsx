"use client";

import {
  DeckCard,
  DeckCardText,
  DeckCardTitle,
  DeckCardTopic,
  isLongTitle,
} from "@ratel/design-system/deck-card";
import dynamic from "next/dynamic";
import { cardPaper, cardPictogram } from "@/lib/views/home/card-paper";
import { topicWords } from "@/lib/views/home/card-topic";
import type { CardParts } from "../AgentCard";
import { CardPointerProvider } from "../CardPointer";
import { DeckWords } from "./DeckWords";

/** The pictures come after the page, with the press that draws them. */
const DeckPicture = dynamic(() => import("./DeckPicture").then((all) => all.DeckPicture), {
  ssr: false,
});
const DeckMarks = dynamic(() => import("./DeckPicture").then((all) => all.DeckMarks), {
  ssr: false,
});

/**
 * One card of the deck in its place: `depth` 0 is the front card, which has its evidence beside it.
 * The first card behind has its words, because the next movement shows them. A card further back is
 * its paper and its picture.
 */
export function DeckSeat({
  projectId,
  parts,
  depth,
  onShow,
}: {
  projectId: string;
  parts: CardParts;
  depth: number;
  /** Brings a card of the pile to the front. */
  onShow: () => void;
}) {
  const { card, title, summary, severe, severity, state } = parts;
  const front = depth === 0;
  const worded = depth < 2;
  const picture = { card, view: parts.view };
  return (
    <CardPointerProvider>
      <div
        className="card-deck-seat"
        data-depth={depth}
        data-front={front ? "" : undefined}
        data-top={front ? "" : undefined}
      >
        <DeckCard
          paper={cardPaper(card)}
          inert={!front}
          {...parts.article}
          head={
            worded ? (
              <>
                <DeckCardTopic words={topicWords(card)} pictogram={cardPictogram(card)} />
                <div className="deck-card-end">
                  {severe ? null : severity}
                  {parts.age}
                  {parts.menu}
                </div>
              </>
            ) : null
          }
          over={
            worded && (severe || state || parts.version) ? (
              <>
                {severe ? severity : null}
                {state}
                {parts.version}
              </>
            ) : null
          }
          actions={worded ? parts.actions : null}
          picture={(room) => <DeckPicture {...picture} room={room} still={!front} />}
          marks={worded ? (room) => <DeckMarks {...picture} room={room} /> : undefined}
        >
          {worded ? (
            <>
              <DeckCardTitle
                ref={title.ref}
                id={title.id}
                title={card.title}
                long={isLongTitle(card.title)}
              >
                <span data-card-words>{card.title}</span>
              </DeckCardTitle>
              <DeckCardText ref={summary.ref} id={summary.id}>
                <span data-card-words>{card.summary}</span>
              </DeckCardText>
              {parts.outcome}
            </>
          ) : null}
        </DeckCard>
        {front ? null : (
          <button
            type="button"
            className="card-deck-show"
            aria-label={`Show the card ${card.title}`}
            onClick={onShow}
          />
        )}
      </div>
      {front ? (
        <div className="card-deck-stage">
          {parts.evidence ?? <DeckWords projectId={projectId} card={card} cut={parts.cut} />}
        </div>
      ) : null}
    </CardPointerProvider>
  );
}
