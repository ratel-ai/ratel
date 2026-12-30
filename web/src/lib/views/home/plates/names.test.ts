import assert from "node:assert/strict";
import test from "node:test";
import type { FixCardCellState } from "@/lib/views/fix-requests/card-visual";
import { fixRing } from "../pictures/fix-ring";
import { NAME_LINE, repairedNames } from "./names";

const FRAME = { width: 576, height: 250, place: "top", words: { top: 0, bottom: 0 } } as const;

function testOf({ fixed, passed, failed }: { fixed: number; passed: number; failed: number }) {
  const cells = (["fixed", "pass", "fail"] as FixCardCellState[]).flatMap((state) =>
    Array.from({ length: { fixed, pass: passed, fail: failed }[state as "fixed"] }, (_, index) => ({
      name: `${state} ${index + 1}`,
      state,
    })),
  );
  const total = fixed + passed + failed;
  return {
    caption: "Test",
    before: passed,
    after: fixed + passed,
    total,
    fixed,
    regressed: 0,
    cells,
    more: 0,
  };
}

const namesOf = (counts: Parameters<typeof testOf>[0]) => {
  const test = testOf(counts);
  const ring = fixRing({ eval: test } as unknown as Parameters<typeof fixRing>[0]);
  assert.ok(ring);
  return repairedNames(test, ring, FRAME);
};

test("each case that only the fix passes has its name beside the ring, and no other case", () => {
  const names = namesOf({ fixed: 6, passed: 14, failed: 0 });
  assert.deepEqual(names.map(({ name }) => name).sort(), [
    "fixed 1",
    "fixed 2",
    "fixed 3",
    "fixed 4",
    "fixed 5",
    "fixed 6",
  ]);
});

test("names never lie on each other, on the first line, or out of the picture", () => {
  for (const fixed of [1, 2, 6, 9, 14, 20]) {
    const names = namesOf({ fixed, passed: 20 - fixed, failed: 0 });
    for (const side of ["left", "right"] as const) {
      const ys = names.filter((name) => name.side === side).map(({ y }) => y);
      for (const [at, y] of ys.entries()) {
        assert.ok(y >= 58 && y <= FRAME.height - 12, `${fixed} fixed: y ${y}`);
        if (at > 0) assert.ok(y - (ys[at - 1] as number) >= NAME_LINE - 0.01, `${fixed} fixed`);
      }
    }
  }
});

test("a ring with too many cases for a moon each has no names", () => {
  assert.deepEqual(namesOf({ fixed: 60, passed: 200, failed: 0 }), []);
});
