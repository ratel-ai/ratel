import assert from "node:assert/strict";
import { test } from "node:test";
import { fewer, type RingCase } from "./ring";

test("a ring of a large test has a share of the marks for each state, and each state has one", () => {
  each((random) => {
    const most = 120;
    const states: RingCase[] = ["fixed", "pass", "fail"];
    const sizes = states.map(() => Math.floor(random() ** 3 * 2_000));
    const cases = states.flatMap((state, index) =>
      Array.from({ length: sizes[index] ?? 0 }, () => state),
    );
    const marks = fewer(cases, most);
    assert.equal(marks.length, Math.min(most, cases.length));
    states.forEach((state, index) => {
      const drawn = marks.filter((mark) => mark === state).length;
      const size = sizes[index] ?? 0;
      assert.equal(drawn > 0, size > 0);
      const share = (size / Math.max(1, cases.length)) * marks.length;
      assert.ok(Math.abs(drawn - share) <= 2, `${state}: ${drawn} for ${share}`);
    });
  });
});

/** The same cases on each run: a small seeded generator. */
function each(check: (random: () => number) => void, times = 60): void {
  for (let seed = 1; seed <= times; seed++) {
    let state = seed * 2_654_435_761;
    check(() => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    });
  }
}
