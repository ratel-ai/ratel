import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canMove,
  faithfulness,
  firstState,
  isEnd,
  MIN_TRACES,
  REASON_TEXT,
  reasonOfBuilder,
  waitingReason,
} from "./state";
import { keptToolNotes } from "./tool-notes";

test("the trace gate: fewer than 20 traces wait, 20 and more queue", () => {
  assert.equal(MIN_TRACES, 20);
  assert.equal(firstState(0), "waiting_for_traces");
  assert.equal(firstState(19), "waiting_for_traces");
  assert.equal(firstState(20), "queued");
  assert.equal(firstState(500), "queued");
  assert.equal(
    waitingReason(7),
    "The build starts when 20 traces of this agent arrived: 7 so far, 13 more needed.",
  );
});

test("the state machine: forward only, and ready and failed are the end", () => {
  assert.ok(canMove("waiting_for_traces", "queued"));
  assert.ok(canMove("queued", "building"));
  assert.ok(canMove("building", "ready"));
  assert.ok(canMove("building", "failed"));
  assert.ok(canMove("queued", "failed"));
  assert.ok(!canMove("waiting_for_traces", "building"));
  assert.ok(!canMove("queued", "ready"));
  assert.ok(!canMove("ready", "building"));
  assert.ok(!canMove("failed", "queued"));
  assert.ok(isEnd("ready") && isEnd("failed") && !isEnd("building"));
});

test("the builder's time and USD limits both end as budget_reached", () => {
  assert.equal(reasonOfBuilder("over_budget"), "budget_reached");
  assert.equal(reasonOfBuilder("timed_out"), "budget_reached");
  assert.equal(reasonOfBuilder("failed"), "builder_failed");
});

test("a build that the builder's service refused has a reason of its own, whose text names Ratel Cloud and the code", () => {
  assert.equal(reasonOfBuilder("failed", "service_off"), "service_off");
  assert.equal(reasonOfBuilder("failed", "quota_exceeded"), "quota_exceeded");
  // Ratel Cloud's budget_exceeded comes as over_budget.
  assert.equal(reasonOfBuilder("over_budget", undefined), "budget_reached");
  assert.match(REASON_TEXT.service_off, /Ratel Cloud.*\(service_off\)/);
  assert.match(REASON_TEXT.quota_exceeded, /Ratel Cloud.*\(quota_exceeded\)/);
  assert.match(REASON_TEXT.budget_reached, /Ratel Cloud.*\(budget_exceeded\)/);
});

test("faithfulness: the share of cases whose tool calls equal production, in order", () => {
  assert.equal(faithfulness([]), null);
  assert.equal(
    faithfulness([
      { expected: ["lookup", "refund"], actual: ["lookup", "refund"] },
      { expected: ["lookup"], actual: ["lookup"] },
      { expected: ["lookup", "refund"], actual: ["refund", "lookup"] },
      { expected: ["lookup"], actual: null },
    ]),
    0.5,
  );
  assert.equal(faithfulness([{ expected: [], actual: [] }]), 1);
  assert.equal(faithfulness([{ expected: ["a"], actual: ["a", "a"] }]), 0);
});

test("the tool notes kept are of the agent's tools only, one per tool, with a known source", () => {
  const notes = [
    { name: "lookup_order", source: "code", notes: "Ids start with A." },
    { name: "refund_order", source: "other", notes: "Refunds." },
    { name: "unknown", source: "code", notes: "x" },
    { name: "lookup_order", source: "recorded", notes: "a second note" },
    { name: "cancel_order", source: "recorded", notes: "y".repeat(3_000) },
  ] as const;
  const kept = keptToolNotes(notes as never, ["lookup_order", "refund_order", "cancel_order"]);
  assert.deepEqual(kept.slice(0, 2), [
    { name: "lookup_order", source: "code", notes: "Ids start with A." },
    { name: "refund_order", source: "generated", notes: "Refunds." },
  ]);
  assert.equal(kept[2]?.notes.length, 2_000);
  assert.equal(kept.length, 3);
});
