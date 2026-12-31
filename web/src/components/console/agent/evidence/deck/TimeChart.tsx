"use client";

import { cn } from "@ratel/design-system/cn";
import { PAPERS } from "@ratel/design-system/paper";
import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { niceCeil, smoothPath } from "@/lib/platform/chart";
import type { MetricUnit } from "@/lib/synthesis/metrics/catalog";
import type { MetricResult } from "@/lib/synthesis/metrics/query";
import { measuredText } from "@/lib/views/alerts/format";
import {
  bucketName,
  bucketText,
  type ChartModel,
  type ChartSeries,
  cursorAfter,
  formatMetric,
  lineSegments,
} from "@/lib/views/dashboards/chart-model";
import { chartForm, gridUpTo, timeTicks } from "@/lib/views/home/evidence-reading";
import { usePointAt } from "../../CardPointer";

/**
 * A metric over time as the large chart of a card: a curve through each reading, the first line in
 * coral with a soft area under it. A week of days has a small mark at each reading. With a `limit` the line is neutral, and what is on the
 * wrong side of the limit is coral. The model, the words and the keys are the ones of `MetricChart`.
 */

/** Room over the plot: the halo of a reading, or the pill of a limit, at the top of the scale. */
const TOP = 14;
/** Under the plot: the dates. */
const DATES = 30;
/** Right of the last reading: its halo. */
const HALO = 11;
/** The least room for one date, in px. */
const DATE_ROOM = 62;
/** Readings this far apart have a mark each, in px: closer ones read as one line. */
const MARK_ROOM = 34;
const DENSE_ROOM = 6;
/** About the width of one character of a label, in px. */
const LABEL_CHAR = 6.8;
const PILL_CHAR = 9.6;
const PILL_HEIGHT = 26;

const CORAL = "var(--ds-accent-mark)";
const NEUTRAL = "var(--ds-fg-muted)";
/** The other lines, by their slot: the coral of the charts is too near the first line. */
const OTHERS = [
  "var(--ds-chart-1)",
  "var(--ds-chart-3)",
  "var(--ds-chart-5)",
  "var(--ds-chart-4)",
  "var(--ds-chart-6)",
] as const;

export type ChartLimit = { value: number; below: boolean };

export function TimeChart({
  model,
  result,
  unit,
  label,
  limit,
  now,
  className,
}: {
  model: ChartModel;
  result: MetricResult;
  unit: MetricUnit;
  /** What the chart measures, for its accessible name. */
  label: string;
  limit?: ChartLimit;
  now: Date;
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  const [hover, setHover] = useState<number | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const id = useId();
  const pointAt = usePointAt();
  const { buckets, bucket } = result;
  const { series } = model;
  const active = hover ?? cursor;
  const last = buckets.length - 1;
  const subject = series[0]?.values ?? [];
  const needles = chartForm(subject) === "needles";
  // Between needles there is nothing to read: the mouse and the keys go from one to the next.
  const stops = buckets.flatMap((_, index) =>
    !needles || series.some(({ values }) => (values[index] ?? null) !== null) ? [index] : [],
  );

  useLayoutEffect(() => {
    const box = host.current;
    if (!box) return;
    const measure = () => setSize({ width: box.clientWidth, height: box.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    pointAt(active === null ? null : { time: active });
  }, [active, pointAt]);
  useEffect(() => () => pointAt(null), [pointAt]);

  const readings = series.flatMap(({ values }) => values.filter((value) => value !== null));
  const some = readings.length > 0;
  const grid = gridUpTo({
    scaleMax: Math.max(model.scaleMax, limit ? niceCeil(limit.value) : 0),
    peak: Math.max(limit?.value ?? 0, ...readings),
    unit,
  });
  const { top } = grid;
  // With no reading only a limit says how high the scale is.
  const ticks = some || limit ? grid.ticks : [{ value: 0, label: "" }];
  const pill = limit ? measuredText(limit.value, unit) : null;
  const left = Math.max(30, ...ticks.map((tick) => tick.label.length * LABEL_CHAR + 14));
  const pillWidth = pill ? pill.length * PILL_CHAR + 20 : 0;
  const right = Math.max(left + 40, width - (pill ? pillWidth + HALO + 4 : HALO));
  const base = Math.max(TOP + 40, height - DATES);
  const x = (index: number) =>
    last > 0 ? left + (index / last) * (right - left) : (left + right) / 2;
  const y = (value: number) => base - Math.min(1, top > 0 ? value / top : 0) * (base - TOP);

  const read = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const share = (event.clientX - box.left - left) / Math.max(1, right - left);
    const at = share * last;
    setHover(
      stops.reduce<number | null>(
        (near, stop) => (near === null || Math.abs(stop - at) < Math.abs(near - at) ? stop : near),
        null,
      ),
    );
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = cursor === null ? null : stops.indexOf(cursor);
    const next = stops[cursorAfter(event.key, from, stops.length - 1) ?? -1];
    if (next === undefined) return;
    event.preventDefault();
    // An arrow in a card reads the chart, and does not move the pile.
    event.stopPropagation();
    setCursor(next);
  };

  return (
    <div
      ref={host}
      role="listbox"
      tabIndex={0}
      aria-readonly
      aria-label={`${label}, by ${bucket}${pill ? `. The limit is ${pill}` : ""}`}
      aria-activedescendant={cursor === null ? undefined : `${id}-${cursor}`}
      onKeyDown={onKeyDown}
      onBlur={() => setCursor(null)}
      onPointerDown={read}
      onPointerMove={read}
      onPointerLeave={() => setHover(null)}
      onPointerCancel={() => setHover(null)}
      data-card-scroll
      className={cn(
        "relative min-h-50 touch-pan-y rounded-md outline-none select-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-4 focus-visible:ring-offset-app",
        className,
      )}
    >
      {width > 0 ? (
        <svg
          width={width}
          height={height}
          aria-hidden="true"
          className="absolute inset-0 overflow-visible text-xs"
        >
          {ticks.map((tick) => (
            <g key={tick.value}>
              <line
                x1={left}
                x2={right}
                y1={y(tick.value)}
                y2={y(tick.value)}
                stroke="var(--ds-line-strong)"
                strokeOpacity={0.8}
                strokeDasharray="4 6"
              />
              <text x={0} y={y(tick.value) + 4} className="fill-fg-subtle tabular-nums">
                {tick.label}
              </text>
            </g>
          ))}
          {timeTicks({
            buckets,
            bucket,
            target: Math.max(2, Math.floor((right - left) / DATE_ROOM)),
            now,
          }).map((tick) => (
            <text
              key={tick.index}
              x={Math.min(x(tick.index), width - (tick.label.length * LABEL_CHAR) / 2)}
              y={height - 5}
              textAnchor="middle"
              className={cn("tabular-nums", active === null ? "fill-fg-subtle" : "fill-fg-faint")}
            >
              {tick.label}
            </text>
          ))}
          {limit ? (
            <LimitLine
              id={id}
              values={subject}
              limit={limit}
              needles={needles}
              x={x}
              y={y}
              box={{ left, right, base, width }}
            />
          ) : (
            <Lines id={id} series={series} needles={needles} x={x} y={y} base={base} />
          )}
          {active === null ? null : (
            <Reading
              series={series}
              index={active}
              x={x}
              y={y}
              base={base}
              colorOf={(item) =>
                limit ? sideColor(item.values[active] ?? null, limit) : lineColor(series, item)
              }
            />
          )}
        </svg>
      ) : null}
      {pill && limit && width > 0 ? (
        <span
          aria-hidden
          className="absolute right-0 flex items-center justify-center rounded-full font-pixel text-[15px] leading-none shadow-overlay"
          style={{
            top: y(limit.value) - PILL_HEIGHT / 2,
            width: pillWidth,
            height: PILL_HEIGHT,
            background: PAPERS.cream.paper,
            color: PAPERS.cream.text,
          }}
        >
          {pill}
        </span>
      ) : null}
      {some || width === 0 ? null : (
        <p className="absolute inset-x-0 top-1/2 -translate-y-full text-center text-sm text-fg-subtle">
          No reading in this time
        </p>
      )}
      {buckets.map((start, index) => (
        <div
          key={start}
          id={`${id}-${index}`}
          role="option"
          tabIndex={-1}
          aria-selected={cursor === index}
          className="sr-only"
        >
          {bucketText(result, series, index, unit)}
        </div>
      ))}
      {active !== null && buckets[active] && width > 0 ? (
        <div
          aria-hidden
          className="pointer-events-none absolute z-sticky rounded-lg border border-line bg-overlay px-3 py-2 text-xs whitespace-nowrap shadow-overlay"
          style={{
            top: TOP,
            // Beside the time it reads, on the side with more room.
            ...(x(active) < (left + right) / 2
              ? { left: x(active) + 14 }
              : { right: width - x(active) + 14 }),
          }}
        >
          <p className="text-fg-subtle">{bucketName(buckets[active], bucket)}</p>
          {series.map((item) => (
            <p key={item.key} className="mt-1 flex items-center gap-2">
              {series.length > 1 ? <LineKey color={lineColor(series, item)} /> : null}
              <span className="font-semibold text-fg tabular-nums">
                {formatMetric(item.values[active] ?? null, unit)}
              </span>
              {item.label ? (
                <span className="max-w-40 truncate text-fg-muted">{item.label}</span>
              ) : null}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** The names of the lines, each with a short piece of its line. */
export function LineNames({
  series,
  className,
}: {
  series: readonly ChartSeries[];
  className?: string;
}) {
  return (
    <ul
      aria-label="Lines"
      className={cn("flex gap-x-5 gap-y-1.5 text-ui text-fg-muted", className)}
    >
      {series.map((item) => (
        <li key={item.key} className="flex min-w-0 items-center gap-2.5">
          <LineKey color={lineColor(series, item)} />
          <span className="max-w-44 truncate" title={item.label}>
            {item.label}
          </span>
        </li>
      ))}
    </ul>
  );
}

function LineKey({ color }: { color: string }) {
  return (
    <span aria-hidden className="h-0.5 w-4.5 shrink-0 rounded-full" style={{ background: color }} />
  );
}

type Scale = { x: (index: number) => number; y: (value: number) => number };

function Lines({
  id,
  series,
  needles,
  x,
  y,
  base,
}: Scale & { id: string; series: readonly ChartSeries[]; needles: boolean; base: number }) {
  const [first] = series;
  // Hours of a week: a thick line would fill the space between two of them.
  const dense = x(1) - x(0) < DENSE_ROOM;
  // The first line is the subject: it lies over the others.
  return (
    <>
      <defs>
        <linearGradient id={`${id}-area`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={CORAL} stopOpacity={0.36} />
          <stop offset="1" stopColor={CORAL} stopOpacity={0.03} />
        </linearGradient>
      </defs>
      {first ? <path d={areaOf(first.values, { x, y }, base)} fill={`url(#${id}-area)`} /> : null}
      {[...series].reverse().map((item) => {
        const subject = item === first;
        const color = lineColor(series, item);
        if (subject && needles) {
          return (
            <Needles
              key={item.key}
              values={item.values}
              from={base}
              x={x}
              y={y}
              colorOf={() => color}
            />
          );
        }
        const end = item.values.findLastIndex((value) => value !== null);
        const value = item.values[end];
        return (
          <g key={item.key}>
            <Stroke
              values={item.values}
              x={x}
              y={y}
              color={color}
              width={subject ? (dense ? 1.75 : 2.5) : 1.5}
            />
            {subject ? <Marks values={item.values} x={x} y={y} colorOf={() => color} /> : null}
            {subject && typeof value === "number" ? (
              <EndDot cx={x(end)} cy={y(value)} color={color} />
            ) : null}
          </g>
        );
      })}
    </>
  );
}

/** One line against its limit: neutral, and coral where it is on the wrong side. */
function LimitLine({
  id,
  values,
  limit,
  needles,
  x,
  y,
  box: { left, right, base, width },
}: Scale & {
  id: string;
  values: readonly (number | null)[];
  limit: ChartLimit;
  needles: boolean;
  box: { left: number; right: number; base: number; width: number };
}) {
  const at = y(limit.value);
  const end = values.findLastIndex((value) => value !== null);
  const value = values[end];
  const line = (
    <line x1={left} x2={width - 4} y1={at} y2={at} stroke="var(--ds-fg)" strokeWidth={1.25} />
  );
  if (needles) {
    const colorOf = (reading: number) => sideColor(reading, limit);
    return (
      <>
        <Needles values={values} from={at} x={x} y={y} colorOf={colorOf} />
        {line}
      </>
    );
  }
  return (
    <>
      <clipPath id={`${id}-wrong`}>
        <rect
          x={left - HALO}
          width={right - left + 2 * HALO}
          y={limit.below ? at : 0}
          height={limit.below ? base - at + HALO : at}
        />
      </clipPath>
      <Stroke values={values} x={x} y={y} color={NEUTRAL} width={2} />
      <g clipPath={`url(#${id}-wrong)`}>
        <path d={areaOf(values, { x, y }, at)} fill={CORAL} fillOpacity={0.32} />
        <Stroke values={values} x={x} y={y} color={CORAL} width={2.5} />
      </g>
      {line}
      <Marks values={values} x={x} y={y} colorOf={(reading) => sideColor(reading, limit)} />
      {typeof value === "number" ? (
        <EndDot cx={x(end)} cy={y(value)} color={sideColor(value, limit)} />
      ) : null}
    </>
  );
}

function Stroke({
  values,
  x,
  y,
  color,
  width,
}: Scale & { values: readonly (number | null)[]; color: string; width: number }) {
  return lineSegments(values).map((segment) => {
    const [only] = segment;
    // A reading alone, between two gaps, is a dot.
    if (segment.length === 1 && only !== undefined) {
      return (
        <circle key={only} cx={x(only)} cy={y(values[only] ?? 0)} r={width + 0.75} fill={color} />
      );
    }
    return (
      <path
        key={only}
        d={pathOf(segment, values, { x, y })}
        fill="none"
        stroke={color}
        strokeWidth={width}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    );
  });
}

/** Each reading as a dot on a thin line from one height; the last one has its halo. */
function Needles({
  values,
  from,
  x,
  y,
  colorOf,
}: Scale & {
  values: readonly (number | null)[];
  from: number;
  colorOf: (value: number) => string;
}) {
  const end = values.findLastIndex((value) => value !== null);
  return values.map((value, index) => {
    if (value === null) return null;
    const [cx, cy, color] = [x(index), y(value), colorOf(value)];
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: a reading is its place.
      <g key={index}>
        <line
          x1={cx}
          x2={cx}
          y1={from}
          y2={cy}
          stroke={color}
          strokeOpacity={0.7}
          strokeWidth={1.5}
        />
        {index === end ? (
          <EndDot cx={cx} cy={cy} color={color} />
        ) : (
          <circle cx={cx} cy={cy} r={3.5} fill={color} />
        )}
      </g>
    );
  });
}

/** A small mark at each reading, so the curve between two of them does not read as data. */
function Marks({
  values,
  x,
  y,
  colorOf,
}: Scale & { values: readonly (number | null)[]; colorOf: (value: number) => string }) {
  if (values.length < 2 || x(1) - x(0) < MARK_ROOM) return null;
  return values.map((value, index) =>
    value === null ? null : (
      <circle
        // biome-ignore lint/suspicious/noArrayIndexKey: a reading is its place.
        key={index}
        cx={x(index)}
        cy={y(value)}
        r={3.25}
        fill="var(--ds-app)"
        stroke={colorOf(value)}
        strokeWidth={2}
      />
    ),
  );
}

function EndDot({ cx, cy, color }: { cx: number; cy: number; color: string }) {
  return (
    <>
      <circle cx={cx} cy={cy} r={HALO} fill={color} fillOpacity={0.24} />
      <circle cx={cx} cy={cy} r={5} fill={color} />
    </>
  );
}

/** The time that a person reads: a thin line, and a dot on each line. */
function Reading({
  series,
  index,
  x,
  y,
  base,
  colorOf,
}: Scale & {
  series: readonly ChartSeries[];
  index: number;
  base: number;
  colorOf: (item: ChartSeries) => string;
}) {
  return (
    <>
      <line
        x1={x(index)}
        x2={x(index)}
        y1={0}
        y2={base}
        stroke="var(--ds-fg)"
        strokeOpacity={0.4}
      />
      {series.map((item) => {
        const value = item.values[index];
        return typeof value === "number" ? (
          <circle
            key={item.key}
            cx={x(index)}
            cy={y(value)}
            r={5}
            fill={colorOf(item)}
            stroke="var(--ds-app)"
            strokeWidth={2}
          />
        ) : null;
      })}
    </>
  );
}

function lineColor(series: readonly ChartSeries[], item: ChartSeries): string {
  if (item === series[0]) return CORAL;
  if (item.slot === null) return "var(--ds-fg-faint)";
  // By name, as the slots are, so a line keeps its color when the order of the others moves.
  const others = series
    .slice(1)
    .flatMap(({ slot }) => slot ?? [])
    .sort((a, b) => a - b);
  return OTHERS[others.indexOf(item.slot)] ?? "var(--ds-fg-faint)";
}

function sideColor(value: number | null, { value: limit, below }: ChartLimit): string {
  if (value === null) return NEUTRAL;
  return (below ? value < limit : value > limit) ? CORAL : NEUTRAL;
}

/** The curve through each reading: it never goes over one, nor under one. */
function pathOf(segment: readonly number[], values: readonly (number | null)[], { x, y }: Scale) {
  return smoothPath(segment.map((index) => [x(index), y(values[index] ?? 0)] as const));
}

/** The space between the readings and one height, for each run of readings. */
function areaOf(values: readonly (number | null)[], scale: Scale, to: number): string {
  return lineSegments(values)
    .filter((segment) => segment.length > 1)
    .map((segment) => {
      const [start = 0, end = 0] = [segment[0], segment.at(-1)];
      return `${pathOf(segment, values, scale)}L${round(scale.x(end))},${round(to)}L${round(scale.x(start))},${round(to)}Z`;
    })
    .join("");
}

const round = (value: number) => Math.round(value * 100) / 100;
