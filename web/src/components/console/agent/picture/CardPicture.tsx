"use client";

import { cn } from "@ratel/design-system/cn";
import dynamic from "next/dynamic";
import { useLayoutEffect, useRef, useState } from "react";
import { drawnFromCard, hasPicture } from "@/lib/views/home/card-paper";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import type { CardEvidenceView } from "../evidence/CardEvidence";

/**
 * The picture of a card: a band on the paper of its message, drawn from the card's own data
 * (`cardPicture`) for the real width of its place. It is decoration: the evidence says the same in
 * words, but for the count of a test, which only the ring shows and a screen reader reads here. The band has its height from the first frame, and what comes later fades in.
 */

const Drawing = dynamic(() => import("./drawings").then((module) => module.PictureDrawing), {
  loading: () => null,
});

/** The band's height, in px. */
const HEIGHT = { large: 140, compact: 92 };

/** Whether this card, on this surface, has a band: one that nobody can read here has none. */
export function showsPicture(card: NeedsYouCard, view: CardEvidenceView | null): boolean {
  if (!hasPicture(card)) return false;
  // The ring of a test needs only the card. The other pictures are drawn where evidence is read.
  return Boolean((drawnFromCard(card) && card.fix?.eval?.total) || view?.reader || view?.held);
}

export function CardPicture({
  card,
  view,
  compact = false,
}: {
  card: NeedsYouCard;
  view: CardEvidenceView | null;
  compact?: boolean;
}) {
  const place = useRef<HTMLDivElement>(null);
  const width = useWidth(place);
  const read = view?.read;
  const waits = !drawnFromCard(card) && read?.state === "reading";
  // Only what the reader waited for fades in: a card of the pile comes up with its picture.
  const [waited] = useState(waits);
  return (
    <>
      <TestInWords card={card} />
      <div
        ref={place}
        aria-hidden
        className="relative w-full overflow-clip"
        style={{ height: compact ? HEIGHT.compact : HEIGHT.large }}
        data-card-picture=""
      >
        {width > 0 && !waits ? (
          <div className={cn("absolute inset-0", waited && "card-picture-in")}>
            <Drawing
              card={card}
              data={read?.state === "read" ? read.data : null}
              width={width}
              compact={compact}
            />
          </div>
        ) : null}
      </div>
    </>
  );
}

/** The count of a test, which only the ring shows, for a screen reader. */
export function TestInWords({ card }: { card: NeedsYouCard }) {
  const test = card.fix?.eval;
  if (!test) return null;
  return (
    <p className="sr-only">
      {test.after} of {test.total} cases pass with the fix, {test.before} before it.
    </p>
  );
}

/** The width of the place in whole px, before the first paint and each time it changes. */
function useWidth(place: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = place.current;
    if (!node) return;
    const measure = () => setWidth(node.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [place]);
  return width;
}
