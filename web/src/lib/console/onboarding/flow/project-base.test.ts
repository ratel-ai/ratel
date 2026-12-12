import assert from "node:assert/strict";
import { test } from "node:test";
import { BASE_MIN_DAYS, BASE_MIN_TRACES, hasBase } from "./project-base";

test("a measure has a base with 50 traces over at least 2 days in the last week", () => {
  assert.equal(BASE_MIN_TRACES, 50);
  assert.equal(BASE_MIN_DAYS, 2);
  assert.equal(hasBase({ traces: 50, days: 2 }), true);
  assert.equal(hasBase({ traces: 240, days: 6 }), true);
});

test("a handful of traces, or a burst on one day, is no base", () => {
  assert.equal(hasBase({ traces: 4, days: 1 }), false);
  assert.equal(hasBase({ traces: 49, days: 5 }), false);
  assert.equal(hasBase({ traces: 500, days: 1 }), false);
  assert.equal(hasBase(null), false);
});
