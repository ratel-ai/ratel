import assert from "node:assert/strict";
import { test } from "node:test";
import type { PageTurn } from "@/lib/views/traces/sentiment/page-model";
import {
  type OutcomeCall,
  type TaskOutcomeRow,
  turnTaskOutcomeOf,
} from "@/lib/views/traces/task-outcome";

const BASE = Date.parse("2026-12-10T09:00:00Z");

function call(ordinal: number, tool: string, over: Partial<OutcomeCall> = {}): OutcomeCall {
  return {
    ordinal,
    kind: "invoke",
    targetId: tool,
    occurredAt: new Date(BASE + ordinal * 1000).toISOString(),
    outcome: "ok",
    tookMs: 100,
    ...over,
  };
}

function turn(turnId: string, over: Partial<PageTurn> = {}): PageTurn {
  return {
    turnId,
    sessionId: "s",
    startedAt: new Date(BASE),
    endedAt: new Date(BASE + 60_000),
    costUsd: null,
    cause: null,
    causeSource: null,
    failures: [],
    unmetSearches: 0,
    satisfaction: null,
    reaction: null,
    ...over,
  };
}

function task(over: Partial<TaskOutcomeRow> = {}): TaskOutcomeRow {
  return {
    taskId: "t1",
    turnIds: ["t1", "t2", "t3"],
    result: "not_completed",
    reason: "looped_out",
    cause: "looped_out",
    ...over,
  };
}

const LOOP_CALLS = [
  call(1, "plan"),
  call(2, "search_flights"),
  call(3, "search_flights"),
  call(4, "search_flights"),
  call(5, "search_flights"),
];

test("a task stopped at the step limit: its result, reason and meaning, and the loop's calls marked on the failing turn", () => {
  const outcome = turnTaskOutcomeOf({
    projectId: "p1",
    turnId: "t2",
    task: task(),
    turns: [turn("t2", { cause: "looped_out", causeSource: "rule" })],
    calls: LOOP_CALLS,
    runToolCalls: null,
  });
  assert.ok(outcome);
  assert.equal(outcome.result, "not_completed");
  assert.equal(outcome.reasonLabel.length > 0, true);
  assert.equal(outcome.cause, "looped_out");
  assert.ok(outcome.causeMeaning?.includes("step limit"));
  assert.equal(outcome.failing, true);
  assert.equal(outcome.ordinal, 2);
  assert.equal(outcome.turns, 3);
  assert.deepEqual(
    outcome.marks.map((mark) => [mark.ordinal, mark.kind]),
    [
      [2, "loop"],
      [3, "loop"],
      [4, "loop"],
      [5, "loop"],
    ],
  );
  assert.equal(outcome.endMark, null);
});

test("its other turns name the failing one and mark no call", () => {
  const outcome = turnTaskOutcomeOf({
    projectId: "p1",
    turnId: "t1",
    task: task(),
    turns: [turn("t2", { cause: "looped_out", causeSource: "rule" })],
    calls: LOOP_CALLS,
    runToolCalls: null,
  });
  assert.ok(outcome);
  assert.equal(outcome.failing, false);
  assert.equal(outcome.failingTurnId, "t2");
  assert.equal(outcome.failingOrdinal, 2);
  assert.equal(outcome.failingHref, "/project/p1/traces/turns/t2");
  assert.deepEqual(outcome.marks, []);
  assert.equal(outcome.endMark, null);
});

test("a hidden error marks the call the rule reads it from", () => {
  const calls = [call(1, "save"), call(2, "notify"), call(3, "save")];
  const outcome = turnTaskOutcomeOf({
    projectId: "p1",
    turnId: "t1",
    task: task({ turnIds: ["t1"], reason: "hidden_error", cause: "hidden_error" }),
    turns: [turn("t1", { cause: "hidden_error", causeSource: "rule" })],
    calls,
    runToolCalls: [
      { toolId: "save", ok: true, resultError: "denied" },
      { toolId: "notify", ok: true, resultError: null },
      { toolId: "save", ok: true, resultError: "denied" },
    ],
  });
  assert.deepEqual(
    outcome?.marks.map((mark) => [mark.ordinal, mark.kind]),
    [[3, "hidden_error"]],
  );
});

test("a pending call and any other cause mark the end of the failing turn", () => {
  const pending = turnTaskOutcomeOf({
    projectId: "p1",
    turnId: "t1",
    task: task({ turnIds: ["t1"], reason: "tool_pending", cause: "tool_pending" }),
    turns: [turn("t1", { cause: "tool_pending", causeSource: "rule" })],
    calls: [call(1, "lookup")],
    runToolCalls: null,
  });
  assert.deepEqual(pending?.marks, []);
  assert.match(pending?.endMark ?? "", /asked for a tool/);

  const other = turnTaskOutcomeOf({
    projectId: "p1",
    turnId: "t1",
    task: task({ turnIds: ["t1"], reason: "gave_up", cause: null }),
    turns: [],
    calls: [call(1, "lookup")],
    runToolCalls: null,
  });
  assert.equal(other?.cause, null);
  assert.equal(other?.failing, true, "with no cause, the task's last turn is where it ended");
  assert.ok(other?.endMark);
});

test("a completed task shows no failure", () => {
  for (const result of ["completed", "completed_after_friction"]) {
    assert.equal(
      turnTaskOutcomeOf({
        projectId: "p1",
        turnId: "t1",
        task: task({ result, reason: null, cause: null }),
        turns: [],
        calls: [],
        runToolCalls: null,
      }),
      null,
    );
  }
});
