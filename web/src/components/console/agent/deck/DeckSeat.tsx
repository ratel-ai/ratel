"use client";

import {
  DeckCard,
  DeckCardText,
  DeckCardTitle,
  DeckCardTopic,
  isLongTitle,
} from "@ratel/design-system/deck-card";
import dynamic from "next/dynamic";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cardPaper, cardPictogram } from "@/lib/views/home/card-paper";
import { topicWords } from "@/lib/views/home/card-topic";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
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
const DeckBack = dynamic(() => import("./DeckBack"), { ssr: false });

/** The pictures of the cards behind come one after the other, this far apart, in ms. */
const PICTURE_STEP = 90;

/** What stands beside the card: its evidence, the last of it on its way out, or nothing. */
export type SeatStage = "front" | "leaving" | null;

/**
 * One card of the deck in its place: `depth` 0 is the front card, which has its evidence beside it.
 * The first card behind has its words, because the next movement shows them, and so has a card in the
 * air or in the spread (`worded`). A card further back is its paper and its picture.
 */
export function DeckSeat({
  projectId,
  parts,
  depth,
  worded,
  stage,
  moved,
  backed,
  gone = false,
  picks = depth > 0,
  onTurn,
  onShow,
  onHold,
  onStageGone,
  onRead,
}: {
  projectId: string;
  parts: CardParts;
  depth: number;
  worded: boolean;
  stage: SeatStage;
  /** The deck changed since the page came: the evidence comes up, and does not stand there at once. */
  moved: boolean;
  /** The card has its back: a person turned it over. */
  backed: boolean;
  /** The list let the card go, and it is on its way out over the pile. */
  gone?: boolean;
  /** The card is one large button: behind the front one, or in the spread. */
  picks?: boolean;
  onTurn: () => void;
  /** Brings the card to the front. */
  onShow: () => void;
  /** In the spread: the card with the focus stands up. */
  onHold?: () => void;
  onStageGone: () => void;
  /** Its data is there, or it needs none: the next card can read. */
  onRead?: () => void;
}) {
  const { card, title, summary, severe, severity, state } = parts;
  const front = depth === 0 && !gone;
  const picture = { card, view: parts.view };
  const inTime = useIdle(depth);
  const stageRef = useRef<HTMLDivElement>(null);
  useStageMoves(stageRef, stage, moved, onStageGone);
  const reading = parts.view?.read?.state === "reading";
  // biome-ignore lint/correctness/useExhaustiveDependencies: said one time, when the read ends.
  useEffect(() => {
    if (!reading) onRead?.();
  }, [reading]);
  return (
    <CardPointerProvider>
      <div
        className="card-deck-seat"
        data-seat={card.id}
        data-depth={depth}
        data-front={front ? "" : undefined}
        data-top={front ? "" : undefined}
      >
        <DeckCard
          paper={cardPaper(card)}
          inert={picks || gone}
          {...parts.article}
          head={
            worded ? (
              <>
                <DeckCardTopic
                  words={topicWords(card)}
                  pictogram={cardPictogram(card)}
                  onTurn={hasBack(card) ? onTurn : undefined}
                />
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
          picture={
            inTime
              ? (room) => <DeckPicture {...picture} room={room} still={!front || picks} />
              : undefined
          }
          marks={worded ? (room) => <DeckMarks {...picture} room={room} /> : undefined}
          back={backed ? <DeckBack parts={parts} onTurn={onTurn} /> : null}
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
        {picks && !gone ? (
          <button
            type="button"
            className="card-deck-show"
            aria-label={`Show the card ${card.title}`}
            onClick={onShow}
            onFocus={onHold}
          />
        ) : null}
      </div>
      {stage ? (
        <div
          className="card-deck-stage"
          ref={stageRef}
          data-leaving={stage === "leaving" ? "" : undefined}
          inert={stage === "leaving"}
        >
          {parts.evidence ?? <DeckWords projectId={projectId} card={card} cut={parts.cut} />}
        </div>
      ) : null}
    </CardPointerProvider>
  );
}

/** A card with no reason and no facts has nothing to say on its back. */
const hasBack = (card: NeedsYouCard) =>
  !card.setup && (card.why !== null || card.evidence.some(({ value }) => value));

/** With reduced motion, one evidence fades into the other in this time, in ms. */
const FADE = 150;

/**
 * The new evidence comes up while the card lands, and the last one goes. Not in CSS: the seats change
 * their order in the page, and that starts a CSS animation again.
 */
function useStageMoves(
  ref: RefObject<HTMLElement | null>,
  stage: SeatStage,
  moved: boolean,
  onGone: () => void,
): void {
  const gone = useRef(onGone);
  gone.current = onGone;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `moved` changes with the first new stage.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || stage === null || !moved) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (stage === "front") {
      const up = element.animate(
        [{ opacity: 0, translate: calm ? "0 0" : "0 16px" }, {}],
        calm
          ? { duration: FADE }
          : {
              duration: 620,
              delay: 300,
              easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
              fill: "backwards",
            },
      );
      return () => up.cancel();
    }
    const out = element.animate([{}, { opacity: 0 }], {
      duration: calm ? FADE : 160,
      easing: "ease-out",
      fill: "forwards",
    });
    out.onfinish = () => gone.current();
    return () => out.cancel();
  }, [ref, stage]);
}

/** True at once for the front card, and for each card behind it when the browser has time. */
function useIdle(depth: number): boolean {
  const [ready, setReady] = useState(depth === 0);
  useEffect(() => {
    if (ready) return;
    if (depth === 0) return setReady(true);
    let idle = 0;
    const later = window.setTimeout(() => {
      // Safari has no idle callback.
      if (!window.requestIdleCallback) return setReady(true);
      idle = window.requestIdleCallback(() => setReady(true), { timeout: 1_000 });
    }, depth * PICTURE_STEP);
    return () => {
      window.clearTimeout(later);
      if (idle) window.cancelIdleCallback(idle);
    };
  }, [ready, depth]);
  return ready;
}
