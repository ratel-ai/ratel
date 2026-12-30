"use client";

import { cn } from "@ratel/design-system/cn";
import { type KeyboardEvent, useState } from "react";
import { fmtPercent } from "@/lib/views/harness/percent";
import type { QualityChart as Chart } from "@/lib/views/harness/self-healing";

const DAY_MS = 86_400_000;
const PLOT_HEIGHT = 132;
/** The marks closer than this share of the width put their labels in two rows. */
const NEAR = 0.2;
/** A new line starts after more days than this with no score: nothing says what happened between. */
const MAX_GAP_DAYS = 4;

/**
 * One line, the pass rate of each day, and an upright line where a new version went live. Hover or
 * the arrow keys read a day, and a table has the same numbers for a screen reader. Days are UTC.
 */
export function QualityChart({ chart: { from, to, points, marks } }: { chart: Chart }) {
  const [active, setActive] = useState<number | null>(null);
  const start = Date.parse(from);
  // The end of the last day, so that a mark of today is inside.
  const span = Date.parse(to) + DAY_MS - start;
  const xOf = (at: number) => (at - start) / span;
  const dayX = (day: string) => xOf(Date.parse(day) + DAY_MS / 2);
  // The scale starts below the lowest day, at a round number, and its label says so.
  const lowest = Math.min(...points.map(({ rate }) => rate));
  const floor = Math.max(0, Math.floor((lowest - 0.05) * 5) / 5);
  const yOf = (rate: number) => (1 - (rate - floor) / (1 - floor)) * 100;
  const ticks = [1, (1 + floor) / 2, floor];
  // Room for the names of the marks, and for half a label of the scale.
  const top = marks.length > 0 ? "mt-9" : "mt-2";
  const shown = active === null ? null : points[active];

  const nearest = (x: number) =>
    points.reduce(
      (best, { day }, index) =>
        Math.abs(dayX(day) - x) < Math.abs(dayX(points[best]?.day ?? day) - x) ? index : best,
      0,
    );
  const onKeyDown = (event: KeyboardEvent) => {
    const last = points.length - 1;
    const at = active ?? last + 1;
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setActive(Math.min(last, Math.max(0, next)));
  };

  return (
    <figure className="m-0 flex min-w-0 flex-col" data-quality-chart="">
      <div className="flex">
        <div
          aria-hidden
          className={cn("relative w-10 shrink-0", top)}
          style={{ height: PLOT_HEIGHT }}
        >
          {ticks.map((rate) => (
            <span
              key={rate}
              className="absolute right-2 -translate-y-1/2 text-xs leading-4 text-fg-subtle tabular-nums"
              style={{ top: `${yOf(rate)}%` }}
            >
              {fmtPercent(rate)}
            </span>
          ))}
        </div>
        {/* biome-ignore lint/a11y/useSemanticElements: a chart that the arrow keys read, day by day. */}
        <div
          role="group"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the arrow keys read the days.
          tabIndex={0}
          aria-label="Live quality by day. Use the arrow keys to read a day."
          className={cn(
            "relative min-w-0 flex-1 touch-pan-y rounded-md outline-none select-none focus-visible:ring-2 focus-visible:ring-focus",
            marks.length > 0 ? "pt-9" : "pt-2",
          )}
          onKeyDown={onKeyDown}
          onBlur={() => setActive(null)}
          onPointerMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setActive(nearest((event.clientX - box.left) / Math.max(1, box.width)));
          }}
          onPointerLeave={() => setActive(null)}
        >
          {marks.map(({ at, label }, index) => {
            const x = xOf(Date.parse(at));
            const before = marks[index - 1];
            const isLow = index % 2 === 1 && before && x - xOf(Date.parse(before.at)) < NEAR;
            return (
              <div
                key={at}
                className={cn(
                  "absolute bottom-0 border-l border-dashed border-line-active",
                  isLow ? "top-4" : "top-0",
                )}
                style={{ left: `${x * 100}%` }}
                data-mark=""
              >
                <span
                  className={cn(
                    "absolute top-0 text-xs leading-4 whitespace-nowrap text-fg-muted",
                    x > 0.75 ? "right-1.5" : "left-1.5",
                  )}
                >
                  {label} live
                </span>
              </div>
            );
          })}
          <div className="relative" style={{ height: PLOT_HEIGHT }}>
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              width="100%"
              height={PLOT_HEIGHT}
              aria-hidden="true"
              className="block overflow-visible"
            >
              {ticks.map((rate) => (
                <line
                  key={rate}
                  x1={0}
                  x2={100}
                  y1={yOf(rate)}
                  y2={yOf(rate)}
                  stroke={rate === floor ? "var(--ds-line-strong)" : "var(--ds-line)"}
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              {linesOf(points).map((line) => (
                <polyline
                  key={line[0]?.day}
                  points={line.map(({ day, rate }) => `${dayX(day) * 100},${yOf(rate)}`).join(" ")}
                  fill="none"
                  stroke="var(--ds-chart-1)"
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </svg>
            {points.map(({ day, rate }, index) =>
              // A day alone has no line, so it needs a point.
              index === active ||
              linesOf(points).some((line) => line.length === 1 && line[0]?.day === day) ? (
                <span
                  key={day}
                  aria-hidden
                  className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-app"
                  style={{
                    left: `${dayX(day) * 100}%`,
                    top: `${yOf(rate)}%`,
                    background: "var(--ds-chart-1)",
                  }}
                />
              ) : null,
            )}
            {shown ? (
              <div
                role="status"
                className="pointer-events-none absolute bottom-2 z-sticky rounded-lg border border-line bg-overlay px-3 py-2 text-xs whitespace-nowrap shadow-overlay"
                style={
                  dayX(shown.day) < 0.5
                    ? { left: `calc(${dayX(shown.day) * 100}% + 12px)` }
                    : { right: `calc(${(1 - dayX(shown.day)) * 100}% + 12px)` }
                }
              >
                <span className="text-fg-subtle">{dayText(shown.day)}</span>{" "}
                <span className="font-medium text-fg tabular-nums">{fmtPercent(shown.rate)}</span>{" "}
                <span className="text-fg-muted">of {shown.tasks} tasks</span>
              </div>
            ) : null}
          </div>
        </div>
      </div>
      <div aria-hidden className="mt-1 ml-10 flex justify-between text-xs text-fg-subtle">
        <span>{dayText(from)}</span>
        <span>{dayText(to)}</span>
      </div>
      <table className="sr-only">
        <caption>Live quality by day</caption>
        <thead>
          <tr>
            <th>Day</th>
            <th>Pass rate</th>
            <th>Scored tasks</th>
          </tr>
        </thead>
        <tbody>
          {points.map(({ day, rate, tasks }) => (
            <tr key={day}>
              <td>{dayText(day)}</td>
              <td>{fmtPercent(rate)}</td>
              <td>{tasks}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

function linesOf(points: Chart["points"]): Array<Chart["points"]> {
  const lines: Array<Chart["points"]> = [];
  for (const point of points) {
    const line = lines.at(-1);
    const last = line?.at(-1);
    const isNear = last && Date.parse(point.day) - Date.parse(last.day) <= MAX_GAP_DAYS * DAY_MS;
    if (line && isNear) line.push(point);
    else lines.push([point]);
  }
  return lines;
}

function dayText(day: string): string {
  return new Date(day).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}
