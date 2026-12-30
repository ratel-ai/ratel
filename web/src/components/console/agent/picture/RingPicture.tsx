import { type ReactNode, useId } from "react";
import type { FixRing } from "@/lib/views/home/pictures/fix-ring";
import { markAt, type RingCase, ring } from "@/lib/views/home/pictures/ring";
import { num } from "@/lib/views/home/pictures/stroke";

/**
 * The ring of a test, and what each picture is drawn with: the inks of the paper it stands on
 * (`--paper-*`), and its place. Apart from the other pictures: an MCP App view has only this one.
 */

export type PictureSize = { width: number; compact: boolean };

export const INK = "var(--paper-ink)";
export const MARK = "var(--paper-mark)";
export const ACCENT = "var(--paper-accent)";
export const PAPER = "var(--paper)";

export function RingPicture({
  picture: { cases, passed, fixed },
  width,
  compact,
}: PictureSize & { picture: FixRing }) {
  const hatch = `hatch${useId().replace(/\W/g, "")}`;
  const box = compact
    ? { w: width, h: 92, cx: 66, cy: 46, outer: 42, clear: { from: 110, to: width } }
    : { w: width, h: 140, cx: width / 2, cy: 70, outer: 64 };
  const drawn = ring({ cases, box });
  const words = `of ${cases.length} pass`;
  return (
    <>
      <Svg width={width} compact={compact}>
        <path d={drawn.waves} fill={INK} />
        <path d={drawn.collar} fill={MARK} />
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
                    <circle r={num((drawn.disc ?? 0) - 0.3)} fill={MARK} />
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
          <p className="absolute top-0 left-31 flex h-full flex-col justify-center text-ui text-fg-muted">
            <span>{words}</span>
            {fixed > 0 ? <span>{fixed} fixed</span> : null}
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

const TICK: Record<RingCase, string> = { pass: MARK, fixed: ACCENT, fail: INK };

export function Svg({
  width,
  compact,
  children,
  ...svg
}: PictureSize & {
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

/** One disc of a ring, around its own middle. */
export function Disc({ r, hatch, fill }: { r: number; hatch: string; fill: string }) {
  return (
    <>
      <circle r={num(r - 0.3)} fill={fill} />
      <path d={hatch} fill={PAPER} />
    </>
  );
}
