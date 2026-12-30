import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isDecided,
  LOOKS,
  lookAfter,
  MAX_AGENT_ANSWERS,
  MAX_TRAINING_ANSWERS,
  nextLook,
  testOrder,
} from "./plan";
import { separation } from "./separation";
import type { HarnessCase } from "./types";

const ALL = 60;

test("a run asks for at most 180 agent answers, and for 100 when the first look is clear", () => {
  assert.equal(MAX_AGENT_ANSWERS, 180);
  assert.equal(MAX_TRAINING_ANSWERS + 2 * LOOKS[0], 100);
});

test("the looks are at 20, 40 and 60 cases, or at the end of a smaller set", () => {
  const looksOf = (all: number) => {
    const looks: number[] = [];
    for (let at = nextLook(0, all); at !== null; at = nextLook(at, all)) looks.push(at);
    return looks;
  };
  assert.deepEqual(looksOf(60), [20, 40, 60]);
  assert.deepEqual(looksOf(47), [20, 40, 47]);
  assert.deepEqual(looksOf(20), [20]);
});

test("the test stops when it is clear, or when a gain cannot be proven any more", () => {
  assert.ok(isDecided(7, 0, 20, ALL), "clearly better");
  assert.ok(isDecided(0, 7, 20, ALL), "clearly worse");
  assert.ok(!isDecided(6, 0, 20, ALL), "one look at 5% would call this a win");
  assert.ok(!isDecided(3, 3, 20, ALL), "40 more cases can decide it");
  assert.ok(isDecided(3, 3, 40, ALL), "no lead after two looks");
  assert.ok(!isDecided(5, 1, 40, ALL));
  assert.ok(isDecided(2, 1, 20, 24), "4 more cases cannot prove a gain");
});

test("the next look comes from the cases that changed", () => {
  const arm = (name: "baseline" | "prompt", passes: number) => ({
    arm: name,
    caseResults: Array.from({ length: 20 }, (_, at) => ({
      caseId: `c${at}`,
      result: at < passes ? ("pass" as const) : ("fail" as const),
    })),
  });
  assert.equal(lookAfter([arm("baseline", 5), arm("prompt", 8)], 20, ALL), 40);
  assert.equal(lookAfter([arm("baseline", 5), arm("prompt", 15)], 20, ALL), null);
});

test("the same seed gives the test cases in the same order, and not in the order of time", () => {
  const cases = Array.from({ length: 60 }, (_, at) => ({ id: `c${at}` }) as HarnessCase);
  const idsOf = (seed: string, some = cases) => testOrder(some, seed).map(({ id }) => id);
  assert.deepEqual(idsOf("a"), idsOf("a", cases.toReversed()));
  assert.notDeepEqual(idsOf("a"), idsOf("b"));
  assert.notDeepEqual(idsOf("a").toSorted(), idsOf("a"));
  assert.equal(new Set(idsOf("a")).size, 60);
});

/** Mulberry32: the same numbers in each run of the test. */
function randomOf(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

test("with no real difference, three looks find a false win in at most 5% of the tests", () => {
  const TESTS = 20_000;
  const random = randomOf(2684);
  /** The share of the tests that end with each answer, when `up` and `down` of the cases change. */
  const shareOf = (up: number, down: number) => {
    const ends = { better: 0, worse: 0, close: 0 };
    for (let one = 0; one < TESTS; one += 1) {
      let [better, worse, tested] = [0, 0, 0];
      for (let look = nextLook(0, ALL); look !== null; look = nextLook(tested, ALL)) {
        for (; tested < look; tested += 1) {
          const at = random();
          if (at < up) better += 1;
          else if (at < up + down) worse += 1;
        }
        if (isDecided(better, worse, tested, ALL)) break;
      }
      ends[separation(better, worse)] += 1;
    }
    return { win: ends.better / TESTS, wrong: (ends.better + ends.worse) / TESTS };
  };
  // The agent does not answer the same each time, so some cases change with no real difference.
  for (const changed of [0.05, 0.1, 0.2, 0.3, 0.5, 0.75, 1]) {
    const { win, wrong } = shareOf(changed / 2, changed / 2);
    assert.ok(win <= 0.05, `${changed}: ${win} false wins`);
    assert.ok(wrong <= 0.05, `${changed}: ${wrong} false wins and false losses`);
  }
  // The rule still finds a large gain.
  assert.ok(shareOf(0.4, 0.05).win > 0.95);
});
