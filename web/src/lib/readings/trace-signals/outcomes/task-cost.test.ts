import assert from "node:assert/strict";
import { test } from "node:test";
import { taskCostOf, UNREAD_COST } from "@/lib/readings/trace-signals/outcomes/task-cost";
import type { TurnCost } from "@/lib/readings/trace-signals/outcomes/turn-cost";

const cost = (over: Partial<TurnCost> = {}): TurnCost => ({
  costUsd: 0.01,
  tokens: 100,
  priced: true,
  source: "linked",
  ...over,
});

test("a task's cost sums its turns', and is priced when every call had a price", () => {
  const costs = new Map([
    ["a", cost()],
    ["b", cost({ costUsd: 0.02, tokens: 50.5, source: "events" })],
  ]);
  assert.deepEqual(taskCostOf(["a", "b", "no-calls"], costs), {
    costUsd: 0.03,
    tokens: 151,
    priced: true,
  });
});

test("a task with one unpriced model call is not priced, and keeps the partial sum", () => {
  const costs = new Map([
    ["a", cost()],
    ["b", cost({ costUsd: 0.005, priced: false })],
  ]);
  assert.deepEqual(taskCostOf(["a", "b"], costs), { costUsd: 0.015, tokens: 200, priced: false });
  const none = new Map([["a", cost({ costUsd: null, priced: false })]]);
  assert.deepEqual(taskCostOf(["a"], none), { costUsd: null, tokens: 100, priced: false });
});

test("a task with no model call found is not priced; an unread cost is all null", () => {
  assert.deepEqual(taskCostOf(["a"], new Map()), { costUsd: null, tokens: 0, priced: false });
  assert.deepEqual(taskCostOf(["a"], null), UNREAD_COST);
});
