import assert from "node:assert/strict";
import { test } from "node:test";
import { timeGrid } from "@/lib/console/onboarding/time-grid";

test("a time grid has round steps, at most four of them, and never goes past the run", () => {
  assert.deepEqual(timeGrid(1240), [0, 400, 800, 1200]);
  assert.deepEqual(timeGrid(4000), [0, 1000, 2000, 3000, 4000]);
  assert.deepEqual(timeGrid(0), [0]);
  for (const duration of [0.4, 3, 17, 999, 12_345, 86_400_000]) {
    const grid = timeGrid(duration);
    assert.ok(grid.length >= 2 && grid.length <= 5, `${duration}: ${grid}`);
    assert.ok((grid.at(-1) ?? 0) <= duration * 1.0001);
  }
});
