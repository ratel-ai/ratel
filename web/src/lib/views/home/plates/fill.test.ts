import assert from "node:assert/strict";
import { test } from "node:test";
import type { RingCase } from "../pictures/ring";
import { plateOf } from ".";
import { changedBetween, filledAt } from "./fill";

const CARD = { width: 408, height: 580, place: "card", words: { top: 54, bottom: 212 } } as const;

test("the fill starts at none, never goes back, and all is full after 1.6 s at most", () => {
  for (const fills of [1, 6, 90]) {
    const states = Array.from({ length: 1601 }, (_, time) => filledAt(fills, time));
    assert.equal(states[0], 0);
    assert.equal(states.at(-1), fills);
    states.forEach((state, time) => {
      assert.ok(state >= (states[time - 1] ?? 0));
    });
  }
});

test("each mark that the fix fills is drawn again on its way, also when it is a share of the cases", () => {
  for (const count of [10, 80, 150]) {
    const cases = Array.from(
      { length: count },
      (_, i): RingCase => (i < count / 2 ? "fixed" : "pass"),
    );
    const plate = plateOf(
      { kind: "ring", cases, passed: count, fixed: cases.filter((one) => one === "fixed").length },
      CARD,
    );
    const places = new Set<string>();
    for (let time = 0; time < 1600; time += 16) {
      const [from, to] = [filledAt(plate.fills, time), filledAt(plate.fills, time + 16)];
      for (const { x, y } of changedBetween(plate, from, to)) places.add(`${x} ${y}`);
    }
    assert.equal(places.size, plate.fills);
  }
});
