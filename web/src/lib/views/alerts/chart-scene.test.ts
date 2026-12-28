import assert from "node:assert/strict";
import { test } from "node:test";
import { chartFrame, chartPoints, chartScene } from "./chart-scene";

const AT = new Date("2026-11-24T10:00:00Z");
const MINUTE = 60_000;

test("the chart spans 6 windows before the fire, an hour at least and a day at most", () => {
  const spans = ([5, 15, 60, 1440] as const).map((window) => {
    const frame = chartFrame(window, AT);
    return [(frame.until.getTime() - frame.since.getTime()) / MINUTE, frame.stepMinutes];
  });
  assert.deepEqual(spans, [
    [60, 5],
    [90, 5],
    [360, 15],
    [1440, 60],
  ]);
  const frame = chartFrame(15, AT);
  assert.equal(frame.until.getTime(), AT.getTime());
  // A count reads one window more, so its first point sums a whole window.
  assert.equal(frame.readSince.toISOString(), "2026-11-24T08:15:00.000Z");
});

test("a count or a sum is the rolling total of one window; another value is its bucket's", () => {
  const frame = chartFrame(15, new Date("2026-11-24T10:02:00Z"));
  const buckets = [
    { at: new Date("2026-11-24T08:30:00Z"), value: 1 },
    { at: new Date("2026-11-24T08:35:00Z"), value: 2 },
    { at: new Date("2026-11-24T08:40:00Z"), value: 4 },
    { at: new Date("2026-11-24T08:45:00Z"), value: 8 },
    // The bucket of 10:00 is not whole at 10:02: it is not drawn.
    { at: new Date("2026-11-24T10:00:00Z"), value: 100 },
  ];
  const counts = chartPoints(buckets, frame, "count");
  const at = (iso: string) => counts.find((point) => point.at.toISOString() === iso)?.value;
  assert.equal(at("2026-11-24T08:45:00.000Z"), 7);
  assert.equal(at("2026-11-24T08:50:00.000Z"), 14);
  assert.equal(at("2026-11-24T09:05:00.000Z"), 0);
  assert.equal(counts.at(-1)?.at.toISOString(), "2026-11-24T10:00:00.000Z");
  assert.ok(counts.every((point) => point.at >= frame.since));

  const rates = chartPoints(buckets, frame, "rate");
  const rate = (iso: string) => rates.find((point) => point.at.toISOString() === iso)?.value;
  assert.equal(rate("2026-11-24T08:45:00.000Z"), 4);
  assert.equal(rate("2026-11-24T09:05:00.000Z"), null);
});

test("the scene has the threshold line, the fire point and labels in the metric's unit", () => {
  const frame = chartFrame(5, AT);
  const scene = chartScene({
    title: "Error rate",
    frame,
    points: [
      { at: new Date("2026-11-24T09:10:00Z"), value: 0.1 },
      { at: new Date("2026-11-24T09:15:00Z"), value: null },
      { at: new Date("2026-11-24T09:20:00Z"), value: 0.2 },
      { at: new Date("2026-11-24T09:55:00Z"), value: 0.3 },
      // The fire's own value stands for the bucket that ends with it.
      { at: AT, value: 0.4 },
    ],
    threshold: 0.5,
    fire: { at: AT, value: 0.667 },
    unit: "ratio",
  });
  const { plot } = scene;
  const yOf = (value: number) => plot.bottom - (value / 1) * (plot.bottom - plot.top);
  assert.equal(scene.threshold.y, yOf(0.5));
  assert.equal(scene.threshold.label, "Threshold 50%");
  assert.deepEqual(
    [scene.fire.x, scene.fire.y, scene.fire.label],
    [plot.right, yOf(0.667), "66.7% at 10:00"],
  );
  assert.deepEqual(
    scene.yTicks.map((tick) => tick.label),
    ["0", "25%", "50%", "75%", "100%"],
  );
  assert.deepEqual(
    scene.xTicks.map((tick) => tick.label),
    ["09:00", "09:15", "09:30", "09:45", "10:00"],
  );
  assert.equal(scene.title, "Error rate · last hour");
  // A gap breaks the line; the fire point ends it.
  assert.equal(scene.segments.length, 2);
  assert.deepEqual(scene.segments[1].at(-1), [scene.fire.x, scene.fire.y]);
  assert.equal(scene.segments.flat().filter(([x]) => x === scene.fire.x).length, 1);
});

test("the scale holds a threshold above every value, and a value of 0 everywhere", () => {
  const frame = chartFrame(60, AT);
  const flat = chartScene({
    title: "Traces",
    frame,
    points: [{ at: new Date("2026-11-24T09:00:00Z"), value: 0 }],
    threshold: 0,
    fire: { at: AT, value: null },
    unit: "count",
  });
  assert.equal(flat.yTicks.at(-1)?.label, "1");
  assert.equal(flat.fire.y, null);
  assert.equal(flat.title, "Traces · last 6 hours");
  const high = chartScene({
    title: "Latency p95",
    frame,
    points: [{ at: new Date("2026-11-24T09:00:00Z"), value: 300 }],
    threshold: 2_000,
    fire: { at: AT, value: 2_400 },
    unit: "ms",
  });
  assert.ok(high.threshold.y > high.plot.top && high.threshold.y < high.plot.bottom);
  // The baseline is 0 in any unit: never "0 ms" under seconds.
  assert.deepEqual([high.yTicks[0].label, high.yTicks.at(-1)?.label], ["0", "5\u00a0s"]);
  assert.equal(
    chartScene({ ...frameless(), frame: chartFrame(1440, AT) }).title,
    "X · last 24 hours",
  );
});

function frameless() {
  return {
    title: "X",
    points: [],
    threshold: 1,
    fire: { at: AT, value: 2 },
    unit: null,
  };
}
