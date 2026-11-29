import assert from "node:assert/strict";
import { test } from "node:test";
import { ParseBudget } from "../domain/parse-budget";

function clock(start = 0) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

test("a project under its budget can parse, and one over it waits until its oldest parse leaves the window", () => {
  const time = clock();
  const budget = new ParseBudget({ budgetMs: 1_000, windowMs: 60_000, now: time.now });
  assert.equal(budget.retryAfterMs("a"), 0);
  budget.charge("a", 600);
  time.advance(10_000);
  budget.charge("a", 400);
  assert.equal(budget.retryAfterMs("a"), 50_000);
  // Another project has its own budget.
  assert.equal(budget.retryAfterMs("b"), 0);
  time.advance(50_000);
  assert.equal(budget.retryAfterMs("a"), 0);
});

test("the wait counts only the parses that must leave to go under the budget", () => {
  const time = clock();
  const budget = new ParseBudget({ budgetMs: 1_000, windowMs: 60_000, now: time.now });
  for (const ms of [300, 300, 300, 300]) {
    budget.charge("a", ms);
    time.advance(1_000);
  }
  // 1,200 ms used: once the first 300 ms leaves (at 60 s), 900 ms is left in the window.
  assert.equal(budget.retryAfterMs("a"), 56_000);
});

test("the budget keeps at most maxProjects projects, and drops those with no parse in the window", () => {
  const time = clock();
  const budget = new ParseBudget({ budgetMs: 100, windowMs: 1_000, now: time.now, maxProjects: 2 });
  budget.charge("a", 100);
  budget.charge("b", 100);
  time.advance(1_000);
  budget.charge("c", 100);
  assert.equal(budget.size, 1);
  assert.ok(budget.retryAfterMs("c") > 0);
});

test("many parses close in time take a bounded memory, and still count in full", () => {
  const time = clock();
  const budget = new ParseBudget({ budgetMs: 1_000, windowMs: 60_000, now: time.now });
  for (let i = 0; i < 1_000; i += 1) {
    budget.charge("a", 1);
    time.advance(10);
  }
  // The first second of parses leaves the window at 60 s.
  assert.equal(budget.retryAfterMs("a"), 50_000);
  assert.ok(budget.parsesOf("a") <= 60);
});

test("when every place is held, the project of the oldest parse is forgotten, never a new one refused", () => {
  const time = clock();
  const budget = new ParseBudget({ budgetMs: 100, windowMs: 1_000, now: time.now, maxProjects: 2 });
  budget.charge("a", 100);
  time.advance(10);
  budget.charge("b", 100);
  assert.equal(budget.retryAfterMs("c"), 0);
  budget.charge("c", 50);
  assert.equal(budget.size, 2);
  assert.equal(budget.retryAfterMs("a"), 0);
  assert.ok(budget.retryAfterMs("b") > 0);
});
