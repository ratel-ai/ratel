import type { Aggregation } from "@/lib/contracts/query";
import { niceCeil, smoothPath } from "@/lib/platform/chart";
import type { MetricUnit } from "@/lib/synthesis/metrics/catalog";
import { nothingIsZero } from "@/lib/synthesis/metrics/catalog";
import { measuredText } from "@/lib/views/alerts/format";
import type { AlertWindow } from "@/lib/views/alerts/types";

/** The time a chart shows, and how it reads it: buckets of `stepMinutes` from `readSince`. */
export interface ChartFrame {
  since: Date;
  until: Date;
  windowMinutes: AlertWindow;
  stepMinutes: number;
  /** One window before `since`, on a bucket's start: a count's first point sums a whole window. */
  readSince: Date;
}

export interface ChartPoint {
  at: Date;
  /** Null: nothing to read there, and the line breaks. */
  value: number | null;
}

export interface SceneInput {
  /** The metric's name. */
  title: string;
  frame: ChartFrame;
  points: readonly ChartPoint[];
  threshold: number;
  /** The value the alert compared when it fired: the last point of the line. */
  fire: ChartPoint;
  unit: MetricUnit | null;
}

/** What the image draws, in pixels of a `width` × `height` picture. */
export interface ChartScene {
  width: number;
  height: number;
  title: string;
  subtitle: string;
  plot: { left: number; top: number; right: number; bottom: number };
  /** Runs of [x, y], each one line: a gap of data breaks it. */
  segments: [number, number][][];
  threshold: { y: number; label: string };
  /** `y` null: the alert had no value. */
  fire: { x: number; y: number | null; label: string };
  yTicks: { y: number; label: string }[];
  xTicks: { x: number; label: string }[];
}

/** The light theme of the console (`@ratel/design-system`): Slack shows the picture as it is. */
export const CHART_COLORS = {
  surface: "#ffffff",
  text: "#151716",
  muted: "#434744",
  grid: "#e3e4e2",
  axis: "#c9cbc8",
  series: "#12805f",
  danger: "#b01c3c",
} as const;

/** The step of the buckets of each window: it divides the window, for 12 to 24 points. */
const STEP_MINUTES: Readonly<Record<AlertWindow, number>> = { 5: 5, 15: 5, 60: 15, 1440: 60 };
const MIN_SPAN_MINUTES = 60;
const MAX_SPAN_MINUTES = 1_440;
const WINDOWS_SHOWN = 6;
const MINUTE = 60_000;
/** The axis ticks: the first of these steps, in minutes, that gives 6 ticks at most. */
const TICK_STEPS = [15, 30, 60, 120, 180, 240, 360];
const MAX_TICKS = 6;

const WIDTH = 720;
const HEIGHT = 320;
const PLOT = { left: 64, top: 72, right: 696, bottom: 284 };

/** Six windows before the fire, an hour at least and a day at most. */
export function chartFrame(windowMinutes: AlertWindow, at: Date): ChartFrame {
  const span = Math.min(
    MAX_SPAN_MINUTES,
    Math.max(MIN_SPAN_MINUTES, WINDOWS_SHOWN * windowMinutes),
  );
  const stepMinutes = STEP_MINUTES[windowMinutes];
  const since = new Date(at.getTime() - span * MINUTE);
  const step = stepMinutes * MINUTE;
  const read = since.getTime() - windowMinutes * MINUTE;
  return {
    since,
    until: at,
    windowMinutes,
    stepMinutes,
    readSince: new Date(Math.floor(read / step) * step),
  };
}

/**
 * One point at the end of each whole bucket in the frame. A count or a sum is the total of the
 * window that ends there, as the alert compares it; a missing bucket is 0. Another aggregation
 * cannot be added up: its point is its bucket's value, and a missing bucket is a gap.
 */
export function chartPoints(
  buckets: readonly ChartPoint[],
  frame: ChartFrame,
  aggregation: Aggregation,
): ChartPoint[] {
  const step = frame.stepMinutes * MINUTE;
  const byStart = new Map(buckets.map(({ at, value }) => [at.getTime(), value]));
  const additive = nothingIsZero(aggregation);
  const perWindow = frame.windowMinutes / frame.stepMinutes;
  const points: ChartPoint[] = [];
  for (
    let start = frame.readSince.getTime();
    start + step <= frame.until.getTime();
    start += step
  ) {
    const end = start + step;
    if (end < frame.since.getTime()) continue;
    if (!additive) {
      points.push({ at: new Date(end), value: byStart.get(start) ?? null });
      continue;
    }
    let total = 0;
    for (let i = 0; i < perWindow; i++) total += byStart.get(start - i * step) ?? 0;
    points.push({ at: new Date(end), value: total });
  }
  return points;
}

/** Where everything goes: the scale holds the values, the threshold and the fire. */
export function chartScene({
  title,
  frame,
  points,
  threshold,
  fire,
  unit,
}: SceneInput): ChartScene {
  // The fire's own value stands for the bucket that ends with it.
  const line = [...points.filter(({ at }) => at < fire.at), fire];
  const values = line.flatMap(({ value }) => (value === null ? [] : [value]));
  const top = niceCeil(Math.max(threshold, ...values));
  const xOf = (at: Date) =>
    PLOT.left +
    ((at.getTime() - frame.since.getTime()) / (frame.until.getTime() - frame.since.getTime())) *
      (PLOT.right - PLOT.left);
  const yOf = (value: number) => PLOT.bottom - (value / top) * (PLOT.bottom - PLOT.top);
  const text = (value: number) => measuredText(value, unit);
  const fireY = fire.value === null ? null : yOf(fire.value);
  return {
    width: WIDTH,
    height: HEIGHT,
    title: `${title} · last ${spanText(frame)}`,
    subtitle: "Times in UTC",
    plot: { ...PLOT },
    segments: lineSegments(
      line.map(({ at, value }) => (value === null ? null : [xOf(at), yOf(value)])),
    ),
    threshold: { y: yOf(threshold), label: `Threshold ${text(threshold)}` },
    fire: {
      x: xOf(fire.at),
      y: fireY,
      label:
        fire.value === null
          ? `Fired at ${clock(fire.at)}`
          : `${text(fire.value)} at ${clock(fire.at)}`,
    },
    // The baseline is 0 in any unit: "0 ms" would read wrong under seconds.
    yTicks: yTickValues(top, unit).map((value) => ({
      y: yOf(value),
      label: value === 0 ? "0" : text(value),
    })),
    xTicks: xTickTimes(frame).map((at) => ({ x: xOf(at), label: clock(at) })),
  };
}

/** The scene as an SVG document. Every text is escaped. */
export function sceneSvg(scene: ChartScene): string {
  const { plot, threshold, fire } = scene;
  const c = CHART_COLORS;
  const label = (x: number, y: number, body: string, attrs: string) =>
    `<text x="${n(x)}" y="${n(y)}" ${attrs}>${xmlText(body)}</text>`;
  const thresholdAbove = threshold.y - 6 > plot.top + 10;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${scene.width}" height="${scene.height}" viewBox="0 0 ${scene.width} ${scene.height}" font-family="Geist, sans-serif">`,
    `<rect width="100%" height="100%" fill="${c.surface}"/>`,
    label(plot.left, 30, scene.title, `font-size="17" font-weight="600" fill="${c.text}"`),
    label(plot.left, 52, scene.subtitle, `font-size="12" fill="${c.muted}"`),
    ...scene.yTicks.flatMap((tick) => [
      `<line x1="${plot.left}" x2="${plot.right}" y1="${n(tick.y)}" y2="${n(tick.y)}" stroke="${c.grid}" stroke-width="1"/>`,
      label(
        plot.left - 8,
        tick.y + 4,
        tick.label,
        `font-size="11" fill="${c.muted}" text-anchor="end"`,
      ),
    ]),
    `<line x1="${plot.left}" x2="${plot.right}" y1="${plot.bottom}" y2="${plot.bottom}" stroke="${c.axis}" stroke-width="1"/>`,
    ...scene.xTicks.map((tick) =>
      label(
        tick.x,
        plot.bottom + 20,
        tick.label,
        `font-size="11" fill="${c.muted}" text-anchor="middle"`,
      ),
    ),
    `<line x1="${n(fire.x)}" x2="${n(fire.x)}" y1="${plot.top}" y2="${plot.bottom}" stroke="${c.danger}" stroke-width="1" stroke-dasharray="2 3" opacity="0.6"/>`,
    `<line x1="${plot.left}" x2="${plot.right}" y1="${n(threshold.y)}" y2="${n(threshold.y)}" stroke="${c.danger}" stroke-width="1.5" stroke-dasharray="6 4"/>`,
    label(
      plot.left + 6,
      thresholdAbove ? threshold.y - 6 : threshold.y + 15,
      threshold.label,
      `font-size="11" font-weight="600" fill="${c.danger}"`,
    ),
    ...scene.segments.map((segment) =>
      segment.length === 1
        ? `<circle cx="${n(segment[0][0])}" cy="${n(segment[0][1])}" r="2.5" fill="${c.series}"/>`
        : `<path d="${smoothPath(segment)}" fill="none" stroke="${c.series}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
    ),
    ...(fire.y === null
      ? []
      : [
          `<circle cx="${n(fire.x)}" cy="${n(fire.y)}" r="6" fill="${c.danger}" stroke="${c.surface}" stroke-width="2"/>`,
        ]),
    label(
      fire.x - 10,
      fire.y === null ? plot.top - 6 : Math.max(plot.top - 6, fire.y - 12),
      fire.label,
      `font-size="12" font-weight="600" fill="${c.text}" text-anchor="end"`,
    ),
    "</svg>",
  ].join("\n");
}

/** "hour", "90 minutes", "6 hours": the time a frame shows. */
export function spanText(frame: ChartFrame): string {
  const minutes = (frame.until.getTime() - frame.since.getTime()) / MINUTE;
  if (minutes === 60) return "hour";
  return minutes % 60 === 0 ? `${minutes / 60} hours` : `${minutes} minutes`;
}

/** "09:15", in UTC. */
function clock(at: Date): string {
  return at.toISOString().slice(11, 16);
}

/** Gridlines from 0 to the top: 4 steps, or one per unit for a small count. */
function yTickValues(top: number, unit: MetricUnit | null): number[] {
  const whole = unit === "count" || unit === "tokens";
  const count = whole && top < 4 ? top : 4;
  return Array.from({ length: count + 1 }, (_, i) => (top / count) * i);
}

/** Times on a round step, from the frame's start to its end. */
function xTickTimes(frame: ChartFrame): Date[] {
  const since = frame.since.getTime();
  const until = frame.until.getTime();
  const span = (until - since) / MINUTE;
  const stepMinutes =
    TICK_STEPS.find((step) => span / step <= MAX_TICKS - 1) ?? TICK_STEPS[TICK_STEPS.length - 1];
  const step = stepMinutes * MINUTE;
  const ticks: Date[] = [];
  for (let at = Math.ceil(since / step) * step; at <= until; at += step) ticks.push(new Date(at));
  return ticks;
}

function lineSegments(points: readonly ([number, number] | null)[]): [number, number][][] {
  const segments: [number, number][][] = [];
  let current: [number, number][] = [];
  for (const point of points) {
    if (point) current.push(point);
    else if (current.length > 0) {
      segments.push(current);
      current = [];
    }
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

function n(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function xmlText(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
