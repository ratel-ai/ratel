import assert from "node:assert/strict";
import { test } from "node:test";
import { ALERT_WORDS_MAX, alertWordsRequest, parseAlertWords, wordsProblem } from "./words";

const answer = (fields: Record<string, unknown>) =>
  JSON.stringify({
    name: "Error rate goes up",
    measure: "error_rate",
    aggregation: "rate",
    operator: "above",
    threshold: 10,
    windowMinutes: 60,
    ...fields,
  });

test("an answer becomes a whole alert draft on a metric, a percent read as a share", () => {
  const parsed = parseAlertWords(answer({}));
  assert.ok(parsed.ok);
  assert.equal(parsed.draft.name, "Error rate goes up");
  assert.equal(parsed.draft.operator, "above");
  assert.equal(parsed.draft.threshold, 0.1);
  assert.equal(parsed.draft.windowMinutes, 60);
  assert.equal(parsed.draft.query.kind, "sql");
  assert.equal(parsed.draft.query.form?.measures[0].measure, "error_rate");
  assert.equal(parsed.draft.query.form?.measures[0].aggregation, "rate");
});

test("a measure in its own unit keeps the number: latency in ms, cost in USD", () => {
  const slow = parseAlertWords(
    answer({ measure: "latency", aggregation: "p95", threshold: 8000, windowMinutes: 15 }),
  );
  assert.ok(slow.ok);
  assert.equal(slow.draft.threshold, 8000);
  assert.equal(slow.draft.windowMinutes, 15);
  const cost = parseAlertWords(
    answer({ measure: "cost", aggregation: "sum", threshold: 25, operator: "above" }),
  );
  assert.ok(cost.ok);
  assert.equal(cost.draft.threshold, 25);
});

test("an answer the alert cannot hold is refused, never repaired by a guess", () => {
  for (const bad of [
    "not json",
    answer({ measure: "scorer_pass_rate", aggregation: "rate" }),
    answer({ measure: "latency", aggregation: "sum" }),
    answer({ operator: "equals" }),
    answer({ threshold: -1 }),
    answer({ threshold: 500 }),
    answer({ threshold: "ten" }),
    answer({ windowMinutes: 30 }),
    answer({ measure: "none" }),
  ]) {
    assert.equal(parseAlertWords(bad).ok, false, bad);
  }
});

test("a draft with no name is named after what it watches", () => {
  const parsed = parseAlertWords(answer({ name: " " }));
  assert.ok(parsed.ok);
  assert.equal(parsed.draft.name, "Error rate");
});

test("a name is kept to the alerts page's length", () => {
  const parsed = parseAlertWords(answer({ name: "x".repeat(200) }));
  assert.ok(parsed.ok);
  assert.equal(parsed.draft.name.length, 80);
});

test("the words are checked before any model call", () => {
  assert.match(wordsProblem("   ") ?? "", /Say/);
  assert.match(wordsProblem("x".repeat(ALERT_WORDS_MAX + 1)) ?? "", /at most/);
  assert.equal(wordsProblem("Tell me when errors pass 10%"), null);
});

test("the request names the measures it may pick and holds the words, never a trace", () => {
  const request = alertWordsRequest("Tell me when runs get slow");
  assert.match(request.system, /error_rate/);
  assert.match(request.system, /latency/);
  assert.doesNotMatch(request.system, /scorer_pass_rate/);
  assert.match(request.user, /Tell me when runs get slow/);
  assert.equal(typeof request.schema, "object");
});
