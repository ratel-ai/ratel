import assert from "node:assert/strict";
import { test } from "node:test";
import { costChangeOf, costWarning } from "./cost-change";

const measured = (costUsd: number | null, input: number | null = null, output = input) => ({
  costUsd,
  inputTokens: input,
  outputTokens: output,
});

test("the change is in dollars when both arms have them, else in tokens, else not known", () => {
  assert.equal(costChangeOf(measured(0.1, 100), measured(0.15, 100)), 0.15 / 0.1 - 1);
  assert.equal(costChangeOf(measured(null, 100), measured(0.15, 150)), 0.5);
  assert.equal(costChangeOf(measured(null), measured(null)), null);
  assert.equal(costChangeOf(measured(0), measured(0.1)), null, "a cost of 0 has no price");
});

test("more than 10% is a warning, and less is not", () => {
  assert.equal(costWarning(null), null);
  assert.equal(costWarning(-0.3), null);
  assert.equal(costWarning(0.1), null);
  assert.match(costWarning(0.25) ?? "", /about 25% more/);
});
