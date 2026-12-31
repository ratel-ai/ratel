"use client";

import type { DeckCardRoom } from "@ratel/design-system/deck-card";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { fixRing } from "@/lib/views/home/pictures/fix-ring";
import { placesOfNames, type RingName, repairedNames } from "@/lib/views/home/plates/names";
import { DeckMarks, DeckPicture } from "../deck/DeckPicture";
import type { CardEvidenceView } from "../evidence/CardEvidence";
import type { HudForm } from "./HudCard";

/**
 * The engraved picture of a card of the floating agent with its marks: the count of a test, the limit
 * of an alert, and in the open card the name of each case that the fix repairs, beside its moon.
 */

/** In px: the first line lies on a wide picture. A ring stands clear of it, between its two ends. */
const HEAD = 46;
/** Between a name and the edge of the card. */
const EDGE = 16;

type HudPictureProps = {
  card: NeedsYouCard;
  view: CardEvidenceView | null;
  form: HudForm;
  /** The ring is under the first line, and its names have no room beside it. */
  isNarrow: boolean;
  still: boolean;
  isSeen: boolean;
};

export function HudPicture({ card, view, form, isNarrow, still, isSeen }: HudPictureProps) {
  const place = useRef<HTMLDivElement>(null);
  const isRing = Boolean(card.fix?.eval?.total);
  const isWideRing = isRing && form === "open" && !isNarrow;
  const top = form === "rest" || isWideRing ? 0 : HEAD;
  const [room, setRoom] = useState<DeckCardRoom | null>(null);
  useLayoutEffect(() => {
    const node = place.current;
    if (!node) return;
    const measure = () => {
      const [width, height] = [node.clientWidth, node.clientHeight];
      if (width === 0 || height === 0) return;
      setRoom((now) =>
        now?.width === width && now.height === height && now.top === top
          ? now
          : { width, height, top, bottom: 0 },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [top]);
  const drawn = room
    ? ({ card, view, room, place: form === "rest" ? "side" : "top" } as const)
    : null;
  const names = useNames(isWideRing ? card : null, room);
  return (
    <div ref={place} aria-hidden className="absolute inset-0">
      {drawn ? (
        <>
          <DeckPicture
            {...drawn}
            clear={
              room && names
                ? placesOfNames(names, { ...room, place: "top", words: room })
                : undefined
            }
            still={still}
            isSeen={isSeen}
          />
          <DeckMarks {...drawn} />
          {names?.map((name) => (
            <Name key={`${name.side} ${name.y}`} {...name} width={drawn.room.width} />
          ))}
        </>
      ) : null}
    </div>
  );
}

/** The names beside the ring of a test; null for a card with no names. */
function useNames(card: NeedsYouCard | null, room: DeckCardRoom | null): RingName[] | null {
  const fix = card?.fix;
  return useMemo(() => {
    const ring = fix && fixRing(fix);
    if (!room || !fix?.eval || !ring) return null;
    return repairedNames(fix.eval, ring, { ...room, place: "top", words: room });
  }, [fix, room]);
}

function Name({ name, side, x, y, more, width }: RingName & { width: number }) {
  return (
    <span
      className="hud-card-name"
      data-side={side}
      data-more={more ? "" : undefined}
      style={{
        top: y,
        ...(side === "right" ? { left: x } : { right: width - x }),
        maxWidth: (side === "right" ? width - x : x) - EDGE,
      }}
    >
      <i />
      <span>{name}</span>
    </span>
  );
}
