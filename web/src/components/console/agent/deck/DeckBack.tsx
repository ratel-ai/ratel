"use client";

import { BadgerMark } from "@ratel/design-system/badger-mark";
import type { DeckCardRoom } from "@ratel/design-system/deck-card";
import { Pictogram } from "@ratel/design-system/dot-matrix";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cardPaper, cardPictogram } from "@/lib/views/home/card-paper";
import { topicWords } from "@/lib/views/home/card-topic";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { type PlatePicture, platePoints } from "@/lib/views/home/plates/points";
import type { CardParts } from "../AgentCard";
import { CardPlate } from "../plate/CardPlate";

/**
 * The back of a card: a rosette in a woven border, why the card is here, and at most three of its
 * facts. The sign of the card has both corners, as on a playing card, and each one turns it back.
 */

const FACTS = 3;
/** A reason of more letters than this is a step smaller. */
const LONG_REASON = 130;
/** The woven border of the picture, in px in each size of card. */
const BORDER = 28;

export default function DeckBack({
  parts: { card, age },
  onTurn,
}: {
  parts: Pick<CardParts, "card" | "age">;
  onTurn: () => void;
}) {
  const reason = card.why ?? card.title;
  const sign = <Pictogram rows={cardPictogram(card)} />;
  const corner = useRef<HTMLButtonElement>(null);
  const words = useRef<HTMLDivElement>(null);
  const room = useRoom(words);
  // The first back of the page can load after its card has turned: the button that had the focus is
  // hidden by then, so the focus is lost.
  useEffect(() => {
    if (document.activeElement !== document.body) return;
    if (corner.current?.closest("[data-over]")) corner.current.focus({ preventScroll: true });
  }, []);
  const picture = useMemo<PlatePicture>(
    () => ({ kind: "rosette", border: true, seed: seedOf(card.id) }),
    [card.id],
  );
  const frame = room && { ...room, place: "card" as const, words: room };
  const centre = frame && platePoints(picture, frame).centre;
  return (
    <>
      {frame ? (
        <CardPlate picture={picture} paper={cardPaper(card)} place="card" words={frame} still />
      ) : null}
      {centre ? (
        <BadgerMark className="deck-back-mark" style={{ left: centre.x, top: centre.y }} />
      ) : null}
      <button
        ref={corner}
        type="button"
        className="deck-card-suit deck-back-corner"
        aria-label="Turn the card back"
        title="Turn the card back"
        data-turn=""
        onClick={onTurn}
      >
        {sign}
      </button>
      {/* The same button in the other corner, for a hand. */}
      <button
        type="button"
        className="deck-card-suit deck-back-corner"
        aria-hidden
        tabIndex={-1}
        title="Turn the card back"
        onClick={onTurn}
      >
        {sign}
      </button>
      <div ref={words} className="deck-back-words">
        <div className="deck-back-line">
          <Topic card={card} />
          {age}
        </div>
        <p className="deck-back-reason" data-long={reason.length > LONG_REASON ? "" : undefined}>
          {reason}
        </p>
        <Facts card={card} />
      </div>
    </>
  );
}

function Topic({ card }: { card: NeedsYouCard }) {
  const [type, subject] = topicWords(card);
  return (
    <p className="deck-card-name">
      <b>{type}</b>
      {subject ? <span>{subject}</span> : null}
    </p>
  );
}

function Facts({ card }: { card: NeedsYouCard }) {
  const facts = card.evidence.filter(({ value }) => value).slice(0, FACTS);
  if (facts.length === 0) return null;
  return (
    <dl className="deck-back-facts">
      {facts.map(({ label, value }) => (
        <div key={`${label}: ${value}`}>
          <dt title={label}>{label}</dt>
          <dd title={value}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What the words leave to the rosette, inside the border. */
function useRoom(words: React.RefObject<HTMLElement | null>): DeckCardRoom | null {
  const [room, setRoom] = useState<DeckCardRoom | null>(null);
  useLayoutEffect(() => {
    const block = words.current;
    const side = block?.parentElement;
    if (!block || !side) return;
    const measure = () => {
      if (side.offsetHeight === 0) return;
      setRoom({
        width: side.offsetWidth,
        height: side.offsetHeight,
        top: BORDER,
        bottom: side.offsetHeight - block.offsetTop,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(side);
    observer.observe(block);
    return () => observer.disconnect();
  }, [words]);
  return room;
}

/** The same card always has the same rosette. */
const seedOf = (id: string) => [...id].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 97;
