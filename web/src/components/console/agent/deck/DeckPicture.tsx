"use client";

import { BadgerMark } from "@ratel/design-system/badger-mark";
import type { DeckCardRoom } from "@ratel/design-system/deck-card";
import { useMemo } from "react";
import { getMetric } from "@/lib/synthesis/metrics/catalog";
import { formatMetric } from "@/lib/views/dashboards/chart-model";
import { alertOf } from "@/lib/views/home/card-evidence";
import { cardPaper, drawnFromCard } from "@/lib/views/home/card-paper";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { cardPicture, overTime } from "@/lib/views/home/pictures/choose";
import { moonOfCase } from "@/lib/views/home/pictures/fix-ring";
import { isSea } from "@/lib/views/home/plates/forms";
import type { PlateFrame, PlatePlace } from "@/lib/views/home/plates/frame";
import { type PlatePicture, platePoints } from "@/lib/views/home/plates/points";
import { useCardPointer } from "../CardPointer";
import type { CardEvidenceView } from "../evidence/CardEvidence";
import { CardPlate } from "../plate/CardPlate";

/**
 * The picture of a card of the deck (`CardPlate`) over the full card, and the marks that stand on it
 * as text: the count of a test in its ring, and the limit of an alert at the edge of the card. Both
 * come from the same data and the same room, so a mark is always where the picture has it.
 */

type PictureProps = {
  card: NeedsYouCard;
  view: CardEvidenceView | null;
  room: DeckCardRoom;
  /** Where it stands: over the full card, as in the deck, or beside or over the words. */
  place?: PlatePlace;
  /** Where other words stand on the picture. */
  clear?: PlateFrame["clear"];
  /** The person saw it already, in another form: it stands there at once. */
  isSeen?: boolean;
};

export function DeckPicture({ still, ...props }: PictureProps & { still: boolean }) {
  const drawn = usePicture(props);
  const pointer = useCardPointer();
  if (!drawn) return null;
  const test = props.card.fix?.eval;
  const pointed = !still && test && pointer && "case" in pointer ? pointer.case : null;
  return (
    <CardPlate
      picture={drawn.picture}
      paper={cardPaper(props.card)}
      place={props.place ?? "card"}
      words={props.room}
      clear={props.clear}
      pointed={pointed !== null && test ? moonOfCase(test, pointed) : null}
      still={still || props.isSeen}
    />
  );
}

export function DeckMarks(props: PictureProps) {
  const drawn = usePicture(props);
  const pointer = useCardPointer();
  if (!drawn) return null;
  const { picture, points } = drawn;
  if (picture.kind === "ring" && points.centre) {
    const { x, y } = points.centre;
    return (
      <div className="deck-count" style={{ left: x, top: y }}>
        <b>{picture.passed}</b>
        <span>of {picture.cases.length} pass</span>
      </div>
    );
  }
  if (picture.kind === "hills" && picture.limit && points.limit) {
    const metric = getMetric(alertOf(props.card)?.measure ?? "");
    const { y } = points.limit;
    const place = metric ? freePlace(points, y, metric.label, props.room) : null;
    return (
      <>
        {metric && place !== null ? (
          <span className="deck-limit-name" style={{ left: place, top: y }}>
            {metric.label}
          </span>
        ) : null}
        <span className="deck-limit" style={{ top: y }}>
          {formatMetric(picture.limit.value, metric?.unit ?? "count")}
        </span>
      </>
    );
  }
  // The badger walks on the mountains of a chart, never on the sea of an alert.
  if (picture.kind === "hills" && !isSea(picture) && pointer && "time" in pointer) {
    const part = partOf(props.view, pointer.time);
    const at = part === null ? null : points.frontAt(part);
    if (!at) return null;
    const turn = `translate(${at.x}px, ${at.y}px) rotate(${at.angle}rad) translate(-50%, -88%)`;
    return <BadgerMark className="deck-walker" style={{ transform: turn }} />;
  }
  return null;
}

/** Where a time of the chart is on the front line, from 0 to 1: the line starts at the first reading. */
function partOf(view: CardEvidenceView | null, time: number): number | null {
  const data = view?.read?.state === "read" ? view.read.data : null;
  const values = data?.kind === "chart" ? overTime(data)?.result.series[0]?.values : undefined;
  if (!values) return null;
  const first = values.findIndex((value) => value !== null);
  const last = values.findLastIndex((value) => value !== null);
  return time < first || time > last || first === last ? null : (time - first) / (last - first);
}

/** Null until the data is there: the paper stands alone. */
function usePicture({ card, view, room, place = "card" }: PictureProps) {
  const read = view?.read;
  // The ring of a test needs only the card.
  const reading = read?.state === "reading" && !drawnFromCard(card);
  const data = read?.state === "read" ? read.data : null;
  return useMemo(() => {
    if (reading) return null;
    const picture: PlatePicture = cardPicture(card, data) ?? {
      kind: "rosette",
      seed: card.id.charCodeAt(0),
    };
    const points = platePoints(picture, { ...room, place, words: room });
    return { picture, points };
  }, [card, data, reading, room, place]);
}

/** Shares of the width of the card: the free edge, a letter of the name, and the air around it. */
const NAME = { inset: 0.07, letter: 0.018, air: 0.03 };
/** The front line is looked at in this many places. */
const PLACES = 150;

/** The first place over the line, from the left, with no wave over the limit; null when there is none. */
function freePlace(
  points: ReturnType<typeof platePoints>,
  limit: number,
  name: string,
  { width }: DeckCardRoom,
): number | null {
  const wide = name.length * NAME.letter + NAME.air;
  let from = NAME.inset;
  for (let place = 0; place <= PLACES; place += 1) {
    const part = place / PLACES;
    const at = points.frontAt(part);
    // The pill stands at the right end of the line.
    if (part > 1 - 2 * NAME.inset) return null;
    if (at && at.y <= limit) from = Math.max(from, part + NAME.air);
    else if (part - from >= wide) return from * width;
  }
  return null;
}
