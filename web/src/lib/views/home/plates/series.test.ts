import assert from "node:assert/strict";
import { test } from "node:test";
import { type Series, type Spot, seriesOf } from "./series";

const BOX = { left: 0, width: 408, base: 330, rise: 250 };

test("the line passes through each reading and never over one", () => {
  each((random) => {
    const values = Array.from({ length: 1 + Math.floor(random() * 60) }, () => random() * 90);
    const series = seriesOf({ values, max: 90, gaps: "stop" }, BOX);
    const spots = [...series.stretches.flat(), ...series.alone];
    values.forEach((value, index) => {
      const x = values.length > 1 ? (index / (values.length - 1)) * 408 : 204;
      const near = Math.min(...spots.map((spot) => Math.hypot(spot.x - x, spot.y - yOf(value))));
      assert.ok(near <= 0.5, `reading ${index}`);
    });
    const [low, high] = [Math.min(...values), Math.max(...values)];
    for (const { y } of spots) assert.ok(y >= yOf(high) - 1e-6 && y <= yOf(low) + 1e-6);
  });
});

test("many readings: one point for each group, its highest or its lowest reading, at its own time", () => {
  each((random) => {
    const values = Array.from({ length: 100 + Math.floor(random() * 200) }, () => random() * 90);
    for (const keep of ["highest", "lowest"] as const) {
      const series = seriesOf({ values, max: 90, gaps: "fall", keep }, BOX);
      const points = series.readings.filter((spot) => spot !== null);
      assert.ok(408 / points.length >= 5.5, "room between two points");
      const spots = series.stretches.flat();
      for (const point of points) {
        const index = Math.round((point.x / 408) * (values.length - 1));
        assert.ok(Math.abs(point.y - yOf(values[index] as number)) < 1e-6, "a true reading");
        assert.ok(spots.some((spot) => Math.hypot(spot.x - point.x, spot.y - point.y) <= 0.5));
      }
      // No reading is further than one group from a point that is at least as extreme.
      values.forEach((value, index) => {
        const x = (index / (values.length - 1)) * 408;
        const near = points.filter((point) => Math.abs(point.x - x) <= 9);
        const y = yOf(value) + (keep === "highest" ? 1e-6 : -1e-6);
        assert.ok(near.some((point) => (keep === "highest" ? point.y <= y : point.y >= y)));
      });
    }
  });
});

test("a time with no reading is never a value: the line falls to the ground, or it stops", () => {
  each((random) => {
    const values = Array.from({ length: 3 + Math.floor(random() * 25) }, () =>
      random() < 0.4 ? null : 20 + random() * 70,
    );
    if (values.every((value) => value === null)) return;
    const stop = seriesOf({ values, max: 90, gaps: "stop" }, BOX);
    const fall = seriesOf({ values, max: 90, gaps: "fall" }, BOX);
    values.forEach((value, index) => {
      if (value !== null) return;
      const x = (index / (values.length - 1)) * 408;
      assert.ok(!drawnAt(stop, x), "no line and no dot at the gap");
      const known = values.slice(0, index).some(isKnown) && values.slice(index).some(isKnown);
      if (known) assert.ok(Math.abs(fall.yAt(x) - BOX.base) < 1e-6);
    });
    assert.equal(stop.bridges.length, stop.stretches.length + stop.alone.length - 1);
  });
});

test("many readings with one missing: the line of a rate still stops there", () => {
  const values = Array.from({ length: 168 }, (_, index) => (index === 80 ? null : 0.5));
  const series = seriesOf({ values, max: 1, gaps: "stop" }, BOX);
  assert.equal(series.stretches.length, 2);
  assert.equal(series.bridges.length, 1);
});

test("one reading alone is a peak, or a dot where the line stops at a gap", () => {
  const fall = seriesOf({ values: [6], max: 6, gaps: "fall" }, BOX);
  assert.equal(fall.yAt(204), 80);
  assert.equal(fall.yAt(0), BOX.base);
  const stop = seriesOf({ values: [6], max: 6, gaps: "stop" }, BOX);
  assert.deepEqual([stop.stretches.length, stop.alone.length], [0, 1]);
});

const yOf = (value: number, max = 90) => BOX.base - (value / max) * BOX.rise;
const isKnown = (value: number | null) => value !== null;
const inside = (stretch: Spot[], x: number) =>
  x > (stretch[0]?.x ?? 0) + 1e-6 && x < (stretch.at(-1)?.x ?? 0) - 1e-6;
const drawnAt = ({ stretches, alone }: Series, x: number) =>
  stretches.some((stretch) => inside(stretch, x)) ||
  alone.some((spot) => Math.abs(spot.x - x) < 1e-6);

/** The same shapes on each run. */
function each(check: (random: () => number) => void): void {
  let state = 41;
  const random = () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
  for (let turn = 0; turn < 60; turn++) check(random);
}
