import assert from "node:assert/strict";
import { test } from "node:test";
import type { Decision } from "./decision";
import { decisionCounts, decisionResult, decisionTitle } from "./words";

const decision = (over: Partial<Decision> = {}): Decision => ({
  name: "book_relevance",
  outcome: "applied",
  input: 8,
  kept: 5,
  removed: 3,
  unsure: 1,
  threshold: null,
  model: null,
  items: [],
  notes: [],
  ...over,
});
const NONE = { input: null, kept: null, removed: null, unsure: null };

test("an applied decision says what it removed", () => {
  assert.equal(decisionTitle(decision()), "Decided book_relevance: removed 3 of 8");
  assert.equal(
    decisionTitle(decision({ removed: 0, kept: 8 })),
    "Decided book_relevance: removed nothing",
  );
  assert.equal(
    decisionTitle(decision({ input: null, kept: null })),
    "Decided book_relevance: removed 3",
  );
  assert.equal(decisionTitle(decision({ ...NONE, kept: 5 })), "Decided book_relevance: kept 5");
  assert.equal(decisionTitle(decision(NONE)), "Decided book_relevance");
});

test("a decision that did not finish says so, not that it kept everything", () => {
  assert.equal(decisionTitle(decision({ ...NONE, outcome: "skipped" })), "Skipped book_relevance");
  assert.equal(
    decisionTitle(decision({ ...NONE, outcome: "timeout" })),
    "Timed out deciding book_relevance",
  );
  assert.equal(
    decisionTitle(decision({ ...NONE, outcome: "error" })),
    "Failed to decide book_relevance",
  );
});

test("the sentence says that nothing was removed only when the numbers say it", () => {
  assert.equal(
    decisionResult(decision({ ...NONE, outcome: "timeout", input: 6, removed: 0 })),
    "It ran out of time. Nothing was removed.",
  );
  assert.equal(
    decisionResult(decision({ ...NONE, outcome: "timeout", input: 6, kept: 6 })),
    "It ran out of time. Nothing was removed.",
  );
  assert.equal(
    decisionResult(decision({ ...NONE, outcome: "timeout", input: 6 })),
    "It ran out of time. The trace does not say if anything was removed.",
  );
  assert.equal(
    decisionResult(decision({ ...NONE, outcome: "skipped" })),
    "It did not run. The trace does not say if anything was removed.",
  );
  assert.equal(
    decisionResult(decision({ ...NONE, outcome: null, input: 4 })),
    "4 came in. The trace does not say how it ended.",
  );
});

test("unsure items are said to be part of the kept ones", () => {
  assert.equal(
    decisionResult(decision()),
    "Of the 8 that came in, 3 were removed and 5 kept. 1 of the kept ones was unsure.",
  );
  assert.equal(
    decisionResult(decision({ removed: 1, kept: 7, unsure: 2 })),
    "Of the 8 that came in, 1 was removed and 7 kept. 2 of the kept ones were unsure.",
  );
  assert.equal(decisionResult(decision({ ...NONE, removed: 3 })), "3 were removed.");
});

test("the counts in one line leave out what was not sent", () => {
  assert.equal(decisionCounts(decision()), "8 in · 3 removed · 5 kept (1 unsure)");
  assert.equal(decisionCounts(decision({ ...NONE, removed: 0 })), "0 removed");
  assert.equal(decisionCounts(decision(NONE)), null);
});
