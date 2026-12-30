"use client";

import "@ratel/design-system/deck-card.css";
import "@/components/console/agent/deck/deck.css";
import "./setup-deck.css";
import {
  DeckCard,
  DeckCardText,
  DeckCardTitle,
  DeckCardTopic,
  isLongTitle,
} from "@ratel/design-system/deck-card";
import { SplitCardStage } from "@ratel/design-system/split-card";
import { type ReactNode, useEffect } from "react";
import { makeGrain } from "@/components/console/agent/deck/grain";
import { PICTOGRAMS, setupPaper } from "@/lib/views/home/card-paper";
import type { SetupCardView } from "./SetupCardFrame";
import { SetupLandscape } from "./SetupLandscape";
import { useSetupSeat } from "./seat";

/** The papers of the steps to come that show under the card. */
const SHEETS = 2;

/**
 * A card of the setup in the deck: the sheet with its landscape, and what it needs on the page beside
 * it. Its place gives it the size (`card-deck-table` in `deck.css`), and `useSetupSeat` says how deep
 * it lies. Under a card alone lie the papers of the steps to come.
 */
export function SetupDeckCard({
  card,
  end,
  actions,
  evidence,
  children,
  face = false,
}: {
  card: SetupCardView;
  /** At the end of the first line. */
  end?: ReactNode;
  actions?: ReactNode;
  evidence?: ReactNode;
  /** Under the text. */
  children?: ReactNode;
  /** The card is drawn behind another one: it has no controls and no evidence. */
  face?: boolean;
}) {
  const { words, mood } = card;
  const { depth, onShow } = useSetupSeat();
  const front = depth === 0 && !face;
  const titleId = `${card.cardId}-title`;
  const toCome = front && card.place !== null && card.total !== null ? card.total - card.place : 0;
  useEffect(makeGrain, []);
  return (
    <>
      <div
        className="card-deck-seat setup-seat"
        data-seat={card.cardId}
        data-depth={depth}
        data-front={front ? "" : undefined}
        data-top={front ? "" : undefined}
      >
        <DeckCard
          paper={setupPaper(mood)}
          inert={!front}
          tabIndex={-1}
          aria-labelledby={front ? titleId : undefined}
          data-card={card.cardId}
          data-setup-card={face ? undefined : card.step}
          data-setup-face={face ? "" : undefined}
          head={
            <>
              <DeckCardTopic words={words.topic} pictogram={PICTOGRAMS.paw} />
              {end ? <div className="deck-card-end">{end}</div> : null}
            </>
          }
          picture={({ bottom }) => (
            <SetupLandscape pose={words.pose ?? null} mood={mood} foot={bottom} />
          )}
          actions={actions}
        >
          <DeckCardTitle
            id={front ? titleId : undefined}
            title={words.title}
            long={isLongTitle(words.title)}
          >
            {words.title}
          </DeckCardTitle>
          <DeckCardText>{words.text}</DeckCardText>
          {children}
        </DeckCard>
        {!front && onShow ? (
          <button
            type="button"
            className="card-deck-show"
            aria-label={`Show the card ${words.title}`}
            onClick={onShow}
          />
        ) : null}
      </div>
      {Array.from({ length: Math.min(SHEETS, toCome) }, (_, at) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: papers with nothing on them.
          key={at}
          aria-hidden
          className="card-deck-seat setup-sheet"
          data-depth={at + 1}
        >
          {/* After the first run it is day. */}
          <DeckCard paper="cream" head={null} inert />
        </div>
      ))}
      {evidence ? (
        <SplitCardStage className="card-deck-stage setup-stage" hidden={!front}>
          {evidence}
        </SplitCardStage>
      ) : null}
    </>
  );
}

/** The place of one setup card with no pile around it, such as a step before the project. */
export function SetupDeckTable({ children }: { children: ReactNode }) {
  return (
    <div className="card-deck">
      <div className="card-deck-room">
        <div className="card-deck-table">{children}</div>
      </div>
    </div>
  );
}
