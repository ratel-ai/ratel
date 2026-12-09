import assert from "node:assert/strict";
import { test } from "node:test";
import { restingBox } from "./box";

const pill = { left: 620, top: 848, width: 200, height: 36 };

test("the pill is measured where it rests, not where its way in starts", () => {
  // The hidden widget sits 12 px lower (`translate-y-3`) and comes up as it shows.
  assert.deepEqual(restingBox(pill, "0px 12px"), { ...pill, top: 836 });
  assert.deepEqual(restingBox(pill, "4px 12px 0px"), { ...pill, left: 616, top: 836 });
});

test("a pill that does not move is where it is", () => {
  for (const translate of ["none", "", "0px", "0px 0px", "garbage"]) {
    assert.deepEqual(restingBox(pill, translate), pill, translate);
  }
  // One value is the x axis only.
  assert.deepEqual(restingBox(pill, "8px"), { ...pill, left: 612 });
});

test("a box that the browser measured keeps its size: its fields are not its own", () => {
  // A DOMRect has its fields on its prototype: a spread of it is empty.
  class Measured {
    get left() {
      return 620;
    }
    get top() {
      return 860;
    }
    get width() {
      return 200;
    }
    get height() {
      return 36;
    }
  }
  assert.deepEqual(restingBox(new Measured(), "0px 12px"), {
    left: 620,
    top: 848,
    width: 200,
    height: 36,
  });
  assert.deepEqual(restingBox(new Measured(), "none"), {
    left: 620,
    top: 860,
    width: 200,
    height: 36,
  });
});
