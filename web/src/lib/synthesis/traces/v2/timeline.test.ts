import assert from "node:assert/strict";
import { test } from "node:test";
import { NBSP } from "./format";
import {
  crowdedFolds,
  hasChildren,
  nearestVisible,
  timelineKeyMove,
  timelineShape,
  timeTicks,
  visibleRows,
  withAncestorsOpen,
} from "./timeline";

const plain = (text: string) => text.replaceAll(NBSP, " ");

// root
// ├─ model
// │  ├─ tool a
// │  └─ tool b
// └─ search
// orphan
const DEPTHS = [0, 1, 2, 2, 1, 0];

test("the tree shape comes from preorder depths in one pass", () => {
  const shape = timelineShape(DEPTHS);
  assert.deepEqual(shape.parent, [-1, 0, 1, 1, 0, -1]);
  assert.deepEqual(shape.subtreeEnd, [4, 3, 2, 3, 4, 5]);
  assert.equal(hasChildren(shape, 1), true);
  assert.equal(hasChildren(shape, 2), false);
});

test("a deep chain stays linear", () => {
  const depths = Array.from({ length: 5000 }, (_, index) => index);
  const started = performance.now();
  const shape = timelineShape(depths);
  assert.equal(shape.subtreeEnd[0], 4999);
  assert.ok(performance.now() - started < 200, "5,000 nested spans shape quickly");
});

test("collapsing a span hides its subtree and nothing else", () => {
  const shape = timelineShape(DEPTHS);
  assert.deepEqual(visibleRows(shape, new Set()), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(visibleRows(shape, new Set([1])), [0, 1, 4, 5]);
  assert.deepEqual(visibleRows(shape, new Set([0])), [0, 5]);
  assert.equal(
    nearestVisible(shape, new Set([1]), 3),
    1,
    "a hidden selection surfaces at its collapsed ancestor",
  );
  assert.equal(nearestVisible(shape, new Set([0, 1]), 3), 0);
});

test("the keyboard walks the tree like a tree view", () => {
  const shape = timelineShape(DEPTHS);
  const open = new Set<number>();
  assert.deepEqual(timelineKeyMove("ArrowDown", 0, shape, open), { select: 1 });
  assert.deepEqual(timelineKeyMove("ArrowUp", 0, shape, open), { select: 0 }, "the top stays put");
  assert.deepEqual(
    timelineKeyMove("ArrowLeft", 1, shape, open),
    { toggle: 1 },
    "left closes an open span",
  );
  assert.deepEqual(
    timelineKeyMove("ArrowLeft", 2, shape, open),
    { select: 1 },
    "left on a leaf goes to its parent",
  );
  assert.deepEqual(
    timelineKeyMove("ArrowRight", 1, shape, new Set([1])),
    { toggle: 1 },
    "right opens a closed span",
  );
  assert.deepEqual(
    timelineKeyMove("ArrowRight", 1, shape, open),
    { select: 2 },
    "right on an open span steps in",
  );
  assert.equal(timelineKeyMove("ArrowRight", 2, shape, open), null);
  assert.deepEqual(
    timelineKeyMove("ArrowDown", 1, shape, new Set([1])),
    { select: 4 },
    "down skips a closed subtree",
  );
  assert.deepEqual(timelineKeyMove("End", 0, shape, open), { select: 5 });
  assert.equal(timelineKeyMove("x", 0, shape, open), null);
});

test("axis ticks land on clean steps from zero to the run's duration", () => {
  assert.deepEqual(
    timeTicks(2772).map((tick) => tick.label.replaceAll("\u00a0", " ")),
    ["0 ms", "1 s", "2 s"],
  );
  assert.deepEqual(
    timeTicks(1000).map((tick) => [plain(tick.label), tick.ratio]),
    [
      ["0 ms", 0],
      ["500 ms", 0.5],
      ["1 s", 1],
    ],
  );
  assert.deepEqual(
    timeTicks(181).map((tick) => plain(tick.label)),
    ["0 ms", "50 ms", "100 ms", "150 ms"],
  );
  assert.deepEqual(
    timeTicks(0).map((tick) => tick.ratio),
    [0],
    "a zero-length run still has an origin",
  );
});

// root
// ├─ model
// │  └─ agent      (5 tool calls under it)
// │     ├─ t ×5
// └─ search
const CROWDED = [0, 1, 2, 3, 3, 3, 3, 3, 1];

test("a step with more children than the limit starts folded", () => {
  const shape = timelineShape(CROWDED);
  assert.deepEqual([...crowdedFolds(shape, 4, -1)], [2]);
  assert.deepEqual([...crowdedFolds(shape, 5, -1)], [], "at the limit it stays open");
  assert.deepEqual(visibleRows(shape, crowdedFolds(shape, 4, -1)), [0, 1, 2, 8]);
});

test("the step a link lands on is never folded away", () => {
  const shape = timelineShape(CROWDED);
  assert.deepEqual([...crowdedFolds(shape, 4, 5)], [], "its parent stays open");
  assert.deepEqual([...crowdedFolds(shape, 4, 2)], [2], "folding the step itself still shows it");
});

test("opening a step's ancestors unfolds only what hides it", () => {
  const shape = timelineShape(CROWDED);
  const collapsed = new Set([2, 1]);
  assert.deepEqual([...withAncestorsOpen(shape, collapsed, 5)], []);
  assert.deepEqual([...withAncestorsOpen(shape, new Set([2, 8]), 5)], [8]);
  const unchanged = new Set([2]);
  assert.equal(
    withAncestorsOpen(shape, unchanged, 8),
    unchanged,
    "a visible step keeps the same set",
  );
});
