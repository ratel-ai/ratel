import assert from "node:assert/strict";
import { test } from "node:test";
import { FIRST_LOOK_TURNS, firstLook, firstLookLine, readFirstLook } from "./first-look";

test("the first look needs the low-confidence floor's turns", () => {
  assert.equal(FIRST_LOOK_TURNS, 10);
});

test("under the floor the look counts the finished runs", () => {
  assert.deepEqual(firstLook({ closedTurns: 3, latestRun: null }), {
    kind: "counting",
    turns: 3,
    floor: 10,
  });
  assert.equal(
    firstLookLine({ kind: "counting", turns: 3, floor: 10 }),
    "First reading at 10 runs. 3 so far.",
  );
});

test("each state of the look is said in a few words", () => {
  for (const look of [
    firstLook({ closedTurns: 0, latestRun: null }),
    firstLook({ closedTurns: 10, latestRun: null }),
    firstLook({ closedTurns: 12, latestRun: { status: "completed", turnsScanned: 11 } }),
  ]) {
    assert.ok(firstLookLine(look).split(" ").length <= 8, firstLookLine(look));
  }
});

test("at the floor with no reading yet, the reading is on its way", () => {
  assert.deepEqual(firstLook({ closedTurns: 10, latestRun: null }), { kind: "reading" });
  assert.deepEqual(
    firstLook({ closedTurns: 14, latestRun: { status: "running", turnsScanned: 0 } }),
    { kind: "reading" },
  );
});

test("a thin reading from before the floor is not the look", () => {
  assert.deepEqual(
    firstLook({ closedTurns: 4, latestRun: { status: "completed", turnsScanned: 2 } }),
    { kind: "counting", turns: 4, floor: 10 },
  );
});

test("a completed reading on the floor's turns is ready", () => {
  assert.deepEqual(
    firstLook({ closedTurns: 12, latestRun: { status: "completed", turnsScanned: 11 } }),
    { kind: "ready" },
  );
  assert.equal(firstLookLine({ kind: "ready" }), "Your first reading is ready.");
});

test("the read counts the last thirty days", async () => {
  const windows: number[] = [];
  const look = await readFirstLook("p-1", {
    closedTurns: async (_projectId, from, to) => {
      windows.push((to.getTime() - from.getTime()) / 86_400_000);
      return 6;
    },
    latestRun: async () => null,
    now: () => new Date("2026-12-15T10:00:00Z"),
  });
  assert.deepEqual(windows, [30]);
  assert.deepEqual(look, { kind: "counting", turns: 6, floor: 10 });
});
