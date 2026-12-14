"use client";

import { cn } from "@ratel/design-system/cn";
import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import { PROBLEM_KIND_LABELS } from "@/lib/readings/trace-problems/copy";
import { PROBLEM_GROUP_LABELS } from "@/lib/readings/trace-problems/groups";
import { formatInteger, formatPercent } from "@/lib/synthesis/traces/v2/format";
import type { ParetoBar } from "@/lib/views/health/session-issues/page-model";
import { formatTokens } from "./token-format";

/**
 * The Pareto of Fix these first: every cause's share as a bar, largest
 * first, the few in the first chart color, a step line for the running total and the
 * target as a dashed line. Pointing at the chart (or moving along it with the
 * arrow keys) draws a vertical line at that cause and says what it is, its
 * share, and how much of all the waste is gone if every cause up to it is
 * fixed. The numbers are also in the list beside it.
 */

const WIDTH = 320;
const HEIGHT = 96;
const GAP = 2;

function barTitle(bar: ParetoBar, count: number): string {
  if (!bar.cause) return `Causes ${formatInteger(bar.from)} to ${formatInteger(bar.to)}`;
  const kind = PROBLEM_KIND_LABELS[bar.cause.kind];
  const subject =
    bar.cause.toolIds.length > 0
      ? bar.cause.toolIds.join(" then ")
      : PROBLEM_GROUP_LABELS[bar.cause.group];
  return `${formatInteger(bar.from)} of ${formatInteger(count)}: ${kind}, ${subject}`;
}

export function ParetoChart({
  bars,
  few,
  share,
  causeCount,
  target,
  tokensMeasured,
}: {
  bars: readonly ParetoBar[];
  /** How many causes the list names: their bars are in the first chart color. */
  few: number;
  /** Their part of all waste. */
  share: number;
  causeCount: number;
  /** The share the few reach for, drawn as a dashed line. */
  target: number;
  /** Tokens measured from model calls, or estimated from arguments. */
  tokensMeasured: boolean;
}) {
  const [active, setActive] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const top = Math.max(...bars.map((bar) => bar.share), 0.0001);
  const step = WIDTH / Math.max(1, bars.length);
  const width = Math.max(1, step - GAP);
  const y = (fraction: number) => HEIGHT - Math.min(1, fraction) * HEIGHT;
  const line = bars
    .map(
      (bar, index) =>
        `${index === 0 ? "M" : "L"}${(index * step).toFixed(1)},${y(bar.cumulative).toFixed(1)} L${((index + 1) * step).toFixed(1)},${y(bar.cumulative).toFixed(1)}`,
    )
    .join(" ");

  const pick = (event: PointerEvent<SVGSVGElement>) => {
    const box = svg.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    const x = ((event.clientX - box.left) / box.width) * WIDTH;
    setActive(Math.min(bars.length - 1, Math.max(0, Math.floor(x / step))));
  };
  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    const move =
      event.key === "ArrowRight"
        ? 1
        : event.key === "ArrowLeft"
          ? -1
          : event.key === "Home"
            ? -bars.length
            : event.key === "End"
              ? bars.length
              : 0;
    if (move === 0) return;
    event.preventDefault();
    setActive((current) => Math.min(bars.length - 1, Math.max(0, (current ?? -1) + move)));
  };

  const shown = active === null ? null : bars[active]!;
  const lineX = active === null ? 0 : active * step + width / 2;
  const fixedCauses = shown ? shown.to : 0;

  return (
    <figure className="flex w-full max-w-sm flex-col gap-1.5" data-pareto-chart={bars.length}>
      <div className="relative">
        <svg
          ref={svg}
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="h-24 w-full cursor-crosshair overflow-visible rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-focus"
          role="img"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: the chart is read with the arrow keys, so it takes focus
          tabIndex={0}
          aria-label={`${formatInteger(causeCount)} causes, largest first. The first ${few} make ${formatPercent(share)} of the waste. Use the arrow keys to read each one.`}
          onPointerMove={pick}
          onPointerDown={pick}
          onPointerLeave={() => setActive(null)}
          onKeyDown={onKeyDown}
          onBlur={() => setActive(null)}
        >
          <line
            x1={0}
            x2={WIDTH}
            y1={y(target)}
            y2={y(target)}
            className="stroke-line"
            strokeDasharray="3 3"
            strokeWidth={1}
          />
          {bars.map((bar, index) => {
            const h = Math.max(1, (bar.share / top) * HEIGHT);
            const lit = active === null || index <= active;
            return (
              <rect
                key={bar.from}
                x={index * step}
                y={HEIGHT - h}
                width={width}
                height={h}
                rx={Math.min(2, width / 2)}
                className={cn(
                  index < few ? "fill-chart-1" : "fill-fg-faint",
                  "transition-opacity duration-120",
                  !lit && "opacity-40",
                )}
              />
            );
          })}
          <path d={line} fill="none" className="stroke-fg-muted" strokeWidth={1.5} />
          {shown ? (
            <g data-pareto-active={shown.from}>
              <line
                x1={lineX}
                x2={lineX}
                y1={0}
                y2={HEIGHT}
                className="stroke-fg"
                strokeWidth={1}
              />
              <circle cx={lineX} cy={y(shown.cumulative)} r={3} className="fill-fg" />
              <text
                x={lineX + (lineX / WIDTH > 0.85 ? -6 : 6)}
                y={Math.max(10, y(shown.cumulative) - 6)}
                textAnchor={lineX / WIDTH > 0.85 ? "end" : "start"}
                fontSize={10}
                className="fill-fg font-medium tabular-nums"
              >
                {formatPercent(shown.cumulative)}
              </text>
            </g>
          ) : null}
        </svg>
        {shown ? (
          <div
            role="status"
            className={cn(
              "pointer-events-none absolute bottom-full z-popover mb-2 w-72 rounded-md border border-line bg-overlay px-2.5 py-2 text-xs shadow-overlay",
              lineX / WIDTH > 0.5 ? "-translate-x-full" : "",
            )}
            style={{ left: `${(lineX / WIDTH) * 100}%` }}
          >
            <p className="truncate font-medium text-fg">{barTitle(shown, causeCount)}</p>
            {shown.cause?.template ? (
              <p className="truncate text-fg-muted">{shown.cause.template}</p>
            ) : null}
            <dl className="mt-1.5 grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 tabular-nums">
              <dt className="text-fg-subtle">{shown.cause ? "This cause" : "These causes"}</dt>
              <dd className="text-right text-fg">{formatPercent(shown.share)} of waste</dd>
              {shown.tokens.input + shown.tokens.output > 0 ? (
                <>
                  <dt className="text-fg-subtle">
                    {tokensMeasured ? "Tokens" : "Tokens, estimated"}
                  </dt>
                  <dd className="text-right text-fg">
                    {tokensMeasured ? "" : "≈ "}
                    {formatTokens(shown.tokens)}
                  </dd>
                </>
              ) : null}
              <dt className="text-fg-subtle">
                Fix the first {formatInteger(fixedCauses)} (
                {formatPercent(fixedCauses / Math.max(1, causeCount))} of causes)
              </dt>
              <dd className="text-right font-medium text-fg">
                {formatPercent(shown.cumulative)} gone
              </dd>
            </dl>
          </div>
        ) : null}
      </div>
      <figcaption className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-subtle">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-[2px] bg-chart-1" />
          The {few} to fix first
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-[2px] bg-fg-faint" />
          The other {formatInteger(causeCount - few)}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-px w-3 bg-fg-muted" />
          Waste gone if fixed up to here
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="w-3 border-t border-dashed border-line" />
          {formatPercent(target)}
        </span>
      </figcaption>
    </figure>
  );
}
