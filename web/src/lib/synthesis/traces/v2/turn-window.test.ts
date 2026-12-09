import assert from "node:assert/strict";
import { test } from "node:test";
import { turnWindow } from "./turn-window";

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

test("a short session shows every turn", () => {
  assert.deepEqual(turnWindow(range(1, 12), 5), range(1, 12));
});

test("a long session shows the ends and the turns around the current one", () => {
  assert.deepEqual(turnWindow(range(1, 102), 50), [
    1,
    "gap",
    47,
    48,
    49,
    50,
    51,
    52,
    53,
    "gap",
    102,
  ]);
});

test("no gap stands for a single turn", () => {
  assert.deepEqual(turnWindow(range(1, 102), 5), [1, 2, 3, 4, 5, 6, 7, 8, "gap", 102]);
  assert.deepEqual(turnWindow(range(1, 102), 98), [1, "gap", 95, 96, 97, 98, 99, 100, 101, 102]);
});

test("without a current turn it shows the first and last turns", () => {
  assert.deepEqual(turnWindow(range(1, 102), null), [1, 2, 3, 4, "gap", 99, 100, 101, 102]);
});
