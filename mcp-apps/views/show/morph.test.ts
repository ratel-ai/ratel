import assert from "node:assert/strict";
import { test } from "node:test";
import { matchUnits, placesOf } from "./morph";

const fresh = () => {
  let n = 0;
  return (kind: string) => `${kind}@new${n++}`;
};

test("a unit keeps its key across versions: the same query first, else the same kind in order", () => {
  const before = [
    { key: "stats@0", id: { kind: "stats", exact: "cost" } },
    { key: "chart@1", id: { kind: "chart", exact: "Cost by agent" } },
    { key: "table@2", id: { kind: "table", exact: "Cost by agent" } },
    { key: "table@3", id: { kind: "table", exact: "Top tools" } },
  ];
  const keys = matchUnits(
    before,
    [
      { kind: "table", exact: "Top tools" },
      { kind: "chart", exact: "Cost by model" },
      { kind: "table", exact: "Cost by model" },
      { kind: "health", exact: "health" },
    ],
    fresh(),
  );
  // Top tools matches its own table, not the first table; the other table takes the one left.
  assert.deepEqual(keys, ["table@3", "chart@1", "table@2", "health@new0"]);
});

test("each earlier unit is matched once, and a first draw has only new keys", () => {
  const before = [{ key: "table@0", id: { kind: "table", exact: "A" } }];
  const keys = matchUnits(
    before,
    [
      { kind: "table", exact: "B" },
      { kind: "table", exact: "C" },
    ],
    fresh(),
  );
  assert.deepEqual(keys, ["table@0", "table@new0"]);
  assert.deepEqual(matchUnits([], [{ kind: "stats", exact: "x" }], fresh()), ["stats@new0"]);
});

test("a figure's places keep their keys around the decimal point, so only the places that change move", () => {
  const keys = (text: string) => placesOf(text).map((place) => place.key);
  // The units, the point and the decimals keep their keys; a new tens place is the only new key.
  assert.deepEqual(keys("$3.84"), ["b0$", "w0", "point", "f0", "f1"]);
  assert.deepEqual(keys("$12.10"), ["b0$", "w1", "w0", "point", "f0", "f1"]);
  // Thousands separators and suffixes are places of their own, by their text.
  assert.deepEqual(keys("1,234"), ["w4", "w3,", "w2", "w1", "w0"]);
  assert.deepEqual(keys("4.2 s"), ["w0", "point", "f0", "a0 ", "a1s"]);
  assert.deepEqual(keys("12.4K"), ["w1", "w0", "point", "f0", "a0K"]);
  // A figure with no digits is text.
  assert.deepEqual(
    placesOf("–")
      .map((place) => place.char)
      .join(""),
    "–",
  );
  assert.deepEqual(
    placesOf("−3%")
      .map((place) => place.char)
      .join(""),
    "−3%",
  );
});
