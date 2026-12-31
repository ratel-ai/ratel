import assert from "node:assert/strict";
import test from "node:test";
import type { FixCardCellState } from "@/lib/views/fix-requests/card-visual";
import { fixRing, moonOfCase } from "../pictures/fix-ring";
import { plateOf } from "./index";
import { POINT } from "./lines";
import { NAME_LINE, repairedNames } from "./names";
import { platePoints } from "./points";

const FRAME = { width: 576, height: 250, place: "top", words: { top: 0, bottom: 0 } } as const;
/** The cells of a card end here (`MAX_CELLS`). */
const CELLS = 24;
/** The first line of the card and its arrows end here, in px. */
const HEAD = 44;

type Counts = { fixed: number; passed: number; failed?: number; regressed?: number };

function testOf({ fixed, passed, failed = 0, regressed = 0 }: Counts) {
  const counts = { regressed, fixed, pass: passed, fail: failed };
  // The order of a card's cells: what regressed is first.
  const cells = (Object.keys(counts) as (keyof typeof counts)[]).flatMap((state) =>
    Array.from({ length: counts[state] }, (_, index) => ({
      name: `${state} ${index + 1}`,
      state: state as FixCardCellState,
    })),
  );
  return {
    caption: "Test",
    before: passed + regressed,
    after: fixed + passed,
    total: cells.length,
    fixed,
    regressed,
    cells: cells.slice(0, CELLS),
    more: Math.max(0, cells.length - CELLS),
  };
}

function namesOf(counts: Counts) {
  const test = testOf(counts);
  const ring = fixRing({ eval: test } as unknown as Parameters<typeof fixRing>[0]);
  assert.ok(ring);
  return { test, ring, names: repairedNames(test, ring, FRAME) };
}

test("each case that only the fix passes has its name beside the ring, and no other case", () => {
  const { names } = namesOf({ fixed: 6, passed: 14 });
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
  for (const fixed of [1, 2, 6, 9, 12, 14, 20]) {
    const { names } = namesOf({ fixed, passed: 20 - fixed });
    for (const side of ["left", "right"] as const) {
      const ys = names.filter((name) => name.side === side).map(({ y }) => y);
      for (const [at, y] of ys.entries()) {
        assert.ok(y - NAME_LINE / 2 >= HEAD, `${fixed} fixed: y ${y}`);
        assert.ok(y + NAME_LINE / 2 <= FRAME.height, `${fixed} fixed: y ${y}`);
        if (at > 0) assert.ok(y - (ys[at - 1] as number) >= NAME_LINE - 0.01, `${fixed} fixed`);
      }
    }
  }
});

test("with more names than places the first ones show, then how many more there are", () => {
  for (const counts of [
    { fixed: 12, passed: 8 },
    { fixed: 20, passed: 0 },
    // The card has the names of its first cells only.
    { fixed: 30, passed: 0 },
  ]) {
    const { names } = namesOf(counts);
    const more = names.filter(({ more }) => more);
    assert.equal(more.length, 1, `${counts.fixed} fixed`);
    const shown = names.length - 1;
    assert.equal(more[0]?.name, `and ${counts.fixed - shown} more`);
    assert.equal(names.find(({ name }) => name === "fixed 1")?.side, "right");
  }
  assert.ok(namesOf({ fixed: 6, passed: 14 }).names.every(({ more }) => !more));
});

test("with a case that regressed, each name still stands at a moon that the fix fills", () => {
  const { test, ring, names } = namesOf({ regressed: 2, fixed: 4, passed: 12, failed: 2 });
  assert.equal(names.length, 4);
  const points = platePoints(ring, FRAME);
  for (const { name, side } of names) {
    const moon = moonOfCase(
      test,
      test.cells.findIndex((cell) => cell.name === name),
    );
    assert.ok(moon !== null);
    assert.equal(ring.cases[moon], "fixed", name);
    const { x } = points.moonAt(moon) as { x: number };
    assert.equal(x < (points.centre?.x ?? 0) - 1 ? "left" : "right", side);
  }
});

test("no star of the sky stands under a name", () => {
  const starsOf = (frame: Parameters<typeof plateOf>[1], fixed: number) => {
    const { ring, names } = namesOf({ fixed, passed: 20 - fixed });
    const clear = names.map(({ side, x, y }) => ({
      x: side === "right" ? x : 0,
      y: y - NAME_LINE / 2,
      w: side === "right" ? FRAME.width - x : x,
      h: NAME_LINE,
    }));
    const stars = plateOf(ring, { ...frame, clear })
      .layers({ pointed: null, filled: fixed })
      .flatMap(({ list, points }) =>
        list
          .filter((line) => line.mode === "rule" && line.hold === 0)
          .map((line) => [points[line.from * POINT], points[line.from * POINT + 1]] as number[]),
      );
    return { stars, clear };
  };
  for (const fixed of [1, 6, 12]) {
    const { stars, clear } = starsOf(FRAME, fixed);
    assert.ok(stars.length > 0, "the sky keeps its other stars");
    for (const [x, y] of stars as [number, number][]) {
      const under = clear.some((at) => x > at.x && x < at.x + at.w && y > at.y && y < at.y + at.h);
      assert.ok(!under, `${fixed} fixed: a star at ${x}, ${y}`);
    }
  }
});

test("a ring with too many cases for a moon each has no names", () => {
  assert.deepEqual(namesOf({ fixed: 60, passed: 200 }).names, []);
});
