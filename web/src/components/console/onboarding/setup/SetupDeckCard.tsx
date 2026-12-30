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
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { makeGrain } from "@/components/console/agent/deck/grain";
import { landscapeOf } from "@/lib/console/onboarding/landscape";
import { PICTOGRAMS, setupPaper } from "@/lib/views/home/card-paper";
import { justArrived } from "./arrival";
import type { SetupCardView } from "./SetupCardFrame";
import { SetupLandscape, usePreloadedLandscape } from "./SetupLandscape";
import { useSetupSeat } from "./seat";
import { useSeatDrop, useSeatLeave, useStageRise } from "./seat-motion";

/** The papers of the steps to come that show under the card. */
const SHEETS = 2;

/**
 * A card of the setup in the deck: the sheet with its landscape, and what it needs on the page beside
 * it. Its place gives it the size (`card-deck-table` in `deck.css`), and `useSetupSeat` says how deep
 * it lies. Under a card alone lie the papers of the steps to come.
 */
export function SetupDeckCard({
  card,
  projectId = null,
  end,
  actions,
  evidence,
  children,
  face = false,
}: {
  /** Null before the project exists. */
  projectId?: string | null;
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
  const {
    depth,
    moved = false,
    drops = false,
    under = false,
    onShow,
    onHold,
    onDraw,
  } = useSetupSeat();
  const front = depth === 0 && !face;
  const titleId = `${card.cardId}-title`;
  const toCome = front && card.place !== null && card.total !== null ? card.total - card.place : 0;
  useEffect(makeGrain, []);
  usePreloadedLandscape(front ? landscapeOf(words.pose ?? null, mood) : null);
  const seat = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => onDraw?.(), [onDraw]);
  useSeatDrop(seat, drops);
  // The first run takes the place of the card that listened for it, with no movement: day comes.
  useSeatLeave(
    seat,
    front ? (drops ? "away" : "under") : null,
    () => !drops && projectId !== null && justArrived.has(projectId),
  );
  useStageRise(stage, front, moved || drops);
  return (
    <>
      <div
        ref={seat}
        className="card-deck-seat setup-seat"
        data-seat={card.cardId}
        data-depth={depth}
        data-front={front ? "" : undefined}
        data-under={under ? "" : undefined}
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
          picture={(room) => <SetupLandscape pose={words.pose ?? null} mood={mood} room={room} />}
          // The words of a card behind stand where they are in front: the row keeps its room.
          actions={face ? <span /> : actions}
        >
          <DeckCardTitle
            id={front ? titleId : undefined}
            title={words.title}
            long={isLongTitle(words.title)}
          >
            {words.title}
          </DeckCardTitle>
          <DeckCardText title={words.text}>{words.text}</DeckCardText>
          {children}
        </DeckCard>
        {!front && onShow ? (
          <button
            type="button"
            className="card-deck-show"
            aria-label={`Show the card ${words.title}`}
            onClick={onShow}
            onFocus={onHold}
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
        <SplitCardStage ref={stage} className="card-deck-stage setup-stage" hidden={!front}>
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
