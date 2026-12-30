import assert from "node:assert/strict";
import { test } from "node:test";
import { separation } from "./separation";

test("a few changed cases are too close to separate, however one-sided they are", () => {
  assert.equal(separation(0, 0), "close");
  assert.equal(separation(4, 4), "close");
  // Five of five by chance: 1 in 16. An interval drawn again from these five would look sure.
  assert.equal(separation(5, 0), "close");
  assert.equal(separation(7, 1), "close");
});

test("enough changed cases on one side separate two arms", () => {
  assert.equal(separation(6, 0), "close", "one of three looks: 5% is not enough");
  assert.equal(separation(7, 0), "better");
  assert.equal(separation(12, 2), "better");
  assert.equal(separation(2, 12), "worse");
});
