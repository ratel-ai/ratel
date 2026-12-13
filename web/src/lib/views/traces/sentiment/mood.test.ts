import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { dayStops, MOOD_STOPS, moodColor } from "@/lib/views/traces/sentiment/mood";

test("a value has one color: red unsatisfied, yellow mixed, green satisfied", () => {
  assert.equal(moodColor(0), "#f2667a");
  assert.equal(moodColor(0.55), "rgb(224, 174, 79)");
  assert.equal(moodColor(1), "#5dbf82");
});

test("the graph is colored along the days: each day's stop is its own value's color", () => {
  const stops = dayStops([0.9, 0.2, 0.9]);
  const at = (offset: number) => stops.find((stop) => stop.offset === offset)?.color;
  assert.equal(at(0), moodColor(0.9));
  assert.equal(at(0.5), moodColor(0.2));
  assert.equal(at(1), moodColor(0.9));
  assert.ok(stops.every((stop, i) => i === 0 || stop.offset >= stops[i - 1]!.offset));
});

test("between two days the color follows the line through yellow, never a straight red-green mix", () => {
  const middle = dayStops([1, 0]).find((stop) => stop.offset === 0.5)!;
  assert.equal(middle.color, moodColor(0.5));
});

test("days without an answer have no stop, and one day alone colors the whole graph", () => {
  assert.deepEqual(
    dayStops([null, 0.9, null]).map((stop) => stop.color),
    [moodColor(0.9)],
  );
  assert.deepEqual(dayStops([null, null]), []);
});

test("each hex fallback is its token's value (the first, dark, definition in the design system)", () => {
  const css = readFileSync(
    new URL("../../../../../../packages/design-system/src/styles.css", import.meta.url),
    "utf8",
  );
  for (const stop of MOOD_STOPS) {
    const name = /var\((--ds-[a-z-]+)\)/.exec(stop.color)?.[1];
    assert.ok(name, stop.color);
    const value = new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i").exec(css)?.[1];
    assert.equal(stop.hex.toLowerCase(), value?.toLowerCase(), name);
  }
});
