"use client";

import { memo, type ReactNode, useId, useMemo } from "react";
import type { CardEvidenceData } from "@/lib/views/home/card-evidence";
import type { NeedsYouCard } from "@/lib/views/home/needs-you";
import { blades } from "@/lib/views/home/pictures/blades";
import { type CardPicture, cardPicture } from "@/lib/views/home/pictures/choose";
import { type HillsBox, hills, plain } from "@/lib/views/home/pictures/hills";
import { markAt, type RingCase, ring } from "@/lib/views/home/pictures/ring";
import { num } from "@/lib/views/home/pictures/stroke";
import { tunnel } from "@/lib/views/home/pictures/tunnel";

/**
 * The pictures as SVG, in the inks of the paper they stand on (`--paper-*`). The geometry is in
 * `lib/views/home/pictures`. The accent colors one thing: the data that matters.
 */

type Size = { width: number; compact: boolean };
type Of<K extends CardPicture["kind"]> = Extract<CardPicture, { kind: K }>;

const INK = "var(--paper-ink)";
const LIGHT = "var(--paper-light)";
const ACCENT = "var(--paper-accent)";
const PAPER = "var(--paper)";

/** The space of the card's words at each side. */
const SIDE = { large: 28, compact: 20 };
/** In a compact card a button stands at the end of the band. */
const BUTTON = 60;

export const PictureDrawing = memo(function PictureDrawing({
  card,
  data,
  width,
  compact,
}: Size & { card: NeedsYouCard; data: CardEvidenceData | null }) {
  const picture = useMemo(() => cardPicture(card, data), [card, data]);
  const size = { width, compact };
  switch (picture?.kind) {
    case "ring":
      return <RingPicture picture={picture} {...size} />;
    case "hills":
      return <HillsPicture picture={picture} {...size} />;
    case "tunnel":
      return <TunnelPicture picture={picture} {...size} />;
    case "blades":
      return <BladesPicture picture={picture} {...size} />;
    case "plain":
      return (
        <Svg {...size}>
          <path d={plain(hillsBox(size))} fill={INK} />
        </Svg>
      );
    default:
      return null;
  }
});

function RingPicture({
  picture: { cases, passed },
  width,
  compact,
}: Size & { picture: Of<"ring"> }) {
  const hatch = `hatch${useId().replace(/\W/g, "")}`;
  const box = compact
    ? { w: width, h: 92, cx: 66, cy: 46, outer: 42, clear: { from: 110, to: 214 } }
    : { w: width, h: 140, cx: width / 2, cy: 70, outer: 64 };
  const drawn = ring({ cases, box });
  const words = `of ${cases.length} pass`;
  return (
    <>
      <Svg width={width} compact={compact}>
        <path d={drawn.waves} fill={INK} />
        <path d={drawn.collar} fill={LIGHT} />
        {drawn.disc === null ? (
          drawn.marks.map((mark) => (
            <path
              key={mark.turn}
              d={drawn.tick}
              transform={markAt(mark, true)}
              fill={TICK[mark.state]}
              opacity={mark.state === "fail" ? 0.55 : 1}
            />
          ))
        ) : (
          <>
            <defs>
              <path id={hatch} d={drawn.hatch} />
            </defs>
            {drawn.marks.map((mark) => (
              <g key={mark.turn} transform={markAt(mark)}>
                {mark.state === "fail" ? (
                  <circle
                    r={num((drawn.disc ?? 0) - 1)}
                    fill={PAPER}
                    stroke={INK}
                    strokeWidth="1.2"
                  />
                ) : (
                  <>
                    {mark.state === "fixed" ? (
                      <circle r={num((drawn.disc ?? 0) + 1.6)} fill={ACCENT} />
                    ) : null}
                    <circle r={num((drawn.disc ?? 0) - 0.3)} fill={LIGHT} />
                    <use href={`#${hatch}`} fill={PAPER} />
                  </>
                )}
              </g>
            ))}
          </>
        )}
      </Svg>
      {compact ? (
        <>
          <p className="numeral absolute top-0 left-0 flex h-full w-33 items-center justify-center text-fg">
            {passed}
          </p>
          <p className="absolute top-0 left-31 flex h-full items-center text-ui text-fg-muted">
            {words}
          </p>
        </>
      ) : (
        <p className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="numeral h-7 text-fg">{passed}</span>
          <span className="text-xs text-fg-muted">{words}</span>
        </p>
      )}
    </>
  );
}

const TICK: Record<RingCase, string> = { pass: LIGHT, fixed: ACCENT, fail: INK };

function HillsPicture({ picture: { values, limit }, ...size }: Size & { picture: Of<"hills"> }) {
  const max = Math.max(limit?.value ?? 0, ...values.map((value) => value ?? 0));
  const drawn = hills({ values, max, box: hillsBox(size), limit });
  return (
    <Svg {...size}>
      <path d={drawn.shade} fill={INK} />
      <path d={drawn.shine} fill={LIGHT} />
      <path d={drawn.over} fill={LIGHT} />
      {limit ? (
        <path d={drawn.line} fill={INK} />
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
      {drawn.limitY === null ? null : (
        <rect y={num(drawn.limitY - 0.75)} width={size.width} height="1.5" fill={LIGHT} />
      )}
    </Svg>
  );
}

function TunnelPicture({ picture: { steps }, ...size }: Size & { picture: Of<"tunnel"> }) {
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
      <path d={down} fill="none" stroke={LIGHT} strokeWidth="1" opacity="0.75" />
      {rooms.map((room) => (
        <path
          key={`${room.x}-${room.y}`}
          d={level(room)}
          fill="none"
          stroke={room.marked ? ACCENT : LIGHT}
          strokeWidth={room.marked ? 5 : 3}
        />
      ))}
    </Svg>
  );
}

function BladesPicture({ picture: { runs }, ...size }: Size & { picture: Of<"blades"> }) {
  const { width, compact } = size;
  const side = compact ? SIDE.compact : SIDE.large;
  const base = compact ? 74 : 112;
  const drawn = blades({
    runs,
    box: { w: width, top: 8, base, left: side, right: compact ? BUTTON : side },
  });
  return (
    <Svg {...size}>
      <path d={plain({ w: width, top: 8, base, floor: compact ? 92 : 140 }, 7)} fill={INK} />
      {drawn.map((blade) => (
        <path key={blade.x} d={blade.path} fill={blade.failed ? ACCENT : LIGHT} />
      ))}
      <rect y={base - 0.5} width={width} height="1.5" fill={INK} />
    </Svg>
  );
}

function hillsBox({ width, compact }: Size): HillsBox {
  return compact
    ? { w: width, top: 8, base: 64, floor: 90 }
    : { w: width, top: 10, base: 100, floor: 138 };
}

function Svg({
  width,
  compact,
  children,
  ...svg
}: Size & {
  children: ReactNode;
  strokeLinecap?: "round";
  strokeLinejoin?: "round";
}) {
  const height = compact ? 92 : 140;
  return (
    <svg
      aria-hidden
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="absolute inset-0 block"
      {...svg}
    >
      {children}
    </svg>
  );
}
