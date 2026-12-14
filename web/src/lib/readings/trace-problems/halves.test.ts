import assert from "node:assert/strict";
import { test } from "node:test";
import { halvesByRank } from "./halves";

test("two halves by rank in time: the earlier half first, equal times split by count", () => {
  const items = [{ at: 3 }, { at: 1 }, { at: 2 }, { at: 4 }];
  assert.deepEqual(
    halvesByRank(items, (item) => item.at),
    [
      [{ at: 1 }, { at: 2 }],
      [{ at: 3 }, { at: 4 }],
    ],
  );
  // All at one time: still half and half, not empty and all.
  const same = Array.from({ length: 5 }, (_, id) => ({ id, at: 7 }));
  const [early, late] = halvesByRank(same, (item) => item.at);
  assert.equal(early.length, 2);
  assert.equal(late.length, 3);
  assert.deepEqual(
    halvesByRank([], (item: { at: number }) => item.at),
    [[], []],
  );
});
