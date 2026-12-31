"use client";

import { memo, useMemo } from "react";
import type { CardEvidenceData } from "@/lib/views/home/card-evidence";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { type CardPicture, cardPicture } from "@/lib/views/home/pictures/choose";
import { type HillsBox, hills, plain } from "@/lib/views/home/pictures/hills";
import { discHatch } from "@/lib/views/home/pictures/ring";
import { stems } from "@/lib/views/home/pictures/stems";
import { num } from "@/lib/views/home/pictures/stroke";
import { tunnel } from "@/lib/views/home/pictures/tunnel";
import { ACCENT, Disc, INK, MARK, PAPER, type PictureSize, RingPicture, Svg } from "./RingPicture";

/**
 * The pictures as SVG, in the inks of the paper they stand on (`--paper-*`). The geometry is in
 * `lib/views/home/pictures`. The accent colors one thing: the data that matters.
 */

type Of<K extends CardPicture["kind"]> = Extract<CardPicture, { kind: K }>;

const LIGHT = "var(--paper-light)";

/** The space of the card's words at each side. */
const SIDE = { large: 28, compact: 20 };
/** In a compact card a button stands at the end of the band. */
const BUTTON = 60;

export const PictureDrawing = memo(function PictureDrawing({
  card,
  data,
  width,
  compact,
}: PictureSize & { card: NeedsYouCard; data: CardEvidenceData | null }) {
  const picture = useMemo(() => cardPicture(card, data), [card, data]);
  const size = { width, compact };
  switch (picture?.kind) {
    case "ring":
      return <RingPicture picture={picture} {...size} />;
    case "hills":
      return <HillsPicture picture={picture} {...size} />;
    case "tunnel":
      return <TunnelPicture picture={picture} {...size} />;
    case "stems":
      return <StemsPicture picture={picture} {...size} />;
    case "plain":
      return <PlainPicture limit={picture.limit} {...size} />;
    default:
      return null;
  }
});

function HillsPicture({
  picture: { values, max, limit, gaps },
  ...size
}: PictureSize & { picture: Of<"hills"> }) {
  const drawn = hills({ values, max, box: hillsBox(size), limit, gaps });
  return (
    <Svg {...size}>
      <path d={drawn.shade} fill={INK} />
      <path d={drawn.shine} fill={LIGHT} />
      <path d={drawn.over} fill={LIGHT} />
      <path d={drawn.bridges} fill={INK} opacity="0.6" />
      {limit ? (
        // Round ends: a line of two hours is as short as it is wide.
        <path d={drawn.line} fill={INK} stroke={INK} strokeWidth="0.8" strokeLinejoin="round" />
      ) : (
        // The ink under the accent keeps the line clear on a paper that is close to it.
        <path
          d={drawn.line}
          fill={ACCENT}
          stroke={INK}
          strokeWidth="1.1"
          paintOrder="stroke"
          strokeLinejoin="round"
        />
      )}
      {drawn.limitY === null ? null : <Limit y={drawn.limitY} width={size.width} />}
      {drawn.dots.map(({ x, y, over }) => (
        <circle
          key={x}
          cx={num(Math.min(size.width - DOT, Math.max(DOT, x)))}
          cy={num(y)}
          r={DOT}
          fill={limit ? (over ? LIGHT : INK) : ACCENT}
          stroke={INK}
          strokeWidth="0.8"
        />
      ))}
    </Svg>
  );
}

/** The radius of a reading alone. */
const DOT = 1.7;

/** A plain with no data on it, and the limit of an alert that waits for its first reading. */
function PlainPicture({ limit, ...size }: PictureSize & { limit: number | null }) {
  const box = hillsBox(size);
  return (
    <Svg {...size}>
      <path d={plain(box)} fill={INK} />
      {limit === null ? null : (
        <Limit y={box.base - limit * (box.base - box.top)} width={size.width} />
      )}
    </Svg>
  );
}

/** The ink at its two sides keeps it clear on a paper that is close to the light. */
function Limit({ y, width }: { y: number; width: number }) {
  return (
    <>
      <rect y={num(y - 1.5)} width={width} height="3" fill={INK} />
      <rect y={num(y - 0.75)} width={width} height="1.5" fill={LIGHT} />
    </>
  );
}

function TunnelPicture({ picture: { steps }, ...size }: PictureSize & { picture: Of<"tunnel"> }) {
  const { width, compact } = size;
  const side = compact ? SIDE.compact : SIDE.large;
  const { rooms, shafts, ground } = tunnel({
    steps,
    box: {
      w: width,
      top: compact ? 6 : 8,
      floor: compact ? 90 : 138,
      left: side,
      right: compact ? BUTTON : side,
    },
  });
  const level = (room: (typeof rooms)[number]) => `M${num(room.x)} ${num(room.y)}H${num(room.to)}`;
  const down = shafts
    .map((shaft) => `M${shaft.map(([x, y]) => `${num(x)} ${num(y)}`).join("L")}`)
    .join("");
  return (
    <Svg {...size} strokeLinecap="round" strokeLinejoin="round">
      <path d={ground} fill={INK} />
      {/* The tunnel is empty: the ground stops around it. */}
      <path
        d={down + rooms.map(level).join("")}
        fill="none"
        stroke={PAPER}
        strokeWidth={compact ? 9 : 11}
      />
      <path d={down} fill="none" stroke={MARK} strokeWidth="1" opacity="0.75" />
      {rooms.map((room) => (
        <path
          key={`${room.x}-${room.y}`}
          d={level(room)}
          fill="none"
          stroke={room.marked ? ACCENT : MARK}
          strokeWidth={room.marked ? 5 : 3}
        />
      ))}
    </Svg>
  );
}

function StemsPicture({ picture: { runs }, ...size }: PictureSize & { picture: Of<"stems"> }) {
  const { width, compact } = size;
  const side = compact ? SIDE.compact : SIDE.large;
  const base = compact ? 76 : 116;
  const drawn = stems({
    runs,
    box: { w: width, top: 4, base, left: side, right: compact ? BUTTON : side },
  });
  const hatch = discHatch(drawn.disc);
  return (
    <Svg {...size}>
      <path d={plain({ w: width, top: 4, base, floor: compact ? 92 : 140 }, 7)} fill={INK} />
      <rect y={base - 0.75} width={width} height="1.5" fill={INK} />
      {drawn.stems.map(({ x, y, failed }) => (
        <g key={x}>
          <path
            d={`M${num(x)} ${num(y)}V${base}`}
            stroke={failed ? ACCENT : MARK}
            strokeWidth="1.6"
          />
          <g transform={`translate(${num(x)} ${num(y)})`}>
            {/* Clear of the lines behind it. */}
            <circle r={num(drawn.disc + 2.5)} fill={PAPER} />
            <Disc r={drawn.disc} hatch={hatch} fill={failed ? ACCENT : MARK} />
          </g>
        </g>
      ))}
    </Svg>
  );
}

function hillsBox({ width, compact }: PictureSize): HillsBox {
  return compact
    ? { w: width, top: 8, base: 64, floor: 90 }
    : { w: width, top: 10, base: 100, floor: 138 };
}
