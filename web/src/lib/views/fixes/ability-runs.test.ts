import assert from "node:assert/strict";
import { test } from "node:test";
import { ABILITY_EVAL_ASKS, ABILITY_EVAL_CONTROLS, pickAbilityEvalRuns } from "./ability-runs";

const task = (
  id: string,
  session: string,
  result: string,
  day: number,
  turns = [`${id}-a`, `${id}-b`],
) => ({
  taskId: id,
  sessionId: session,
  turnIds: turns,
  endedAt: new Date(Date.UTC(2026, 11, day)),
  result,
});

test("the asks are the refused tasks' last turns, newest first; the controls are completed tasks of other sessions", () => {
  const tasks = [
    task("r1", "s1", "not_completed", 3),
    task("r2", "s2", "not_completed", 9),
    task("ok-same-session", "s1", "completed", 10),
    task("ok1", "s3", "completed", 8),
    task("ok1-again", "s3", "completed", 7),
    task("friction", "s4", "completed_after_friction", 11),
    task("failed-other", "s5", "not_completed", 12),
    task("ok2", "s6", "completed", 2),
    task("no-turn", "s7", "completed", 13, []),
  ];
  assert.deepEqual(pickAbilityEvalRuns(tasks, new Set(["r1", "r2"])), {
    asks: ["r2-b", "r1-b"],
    controls: ["ok1-b", "ok2-b"],
  });
});

test("a test holds a bounded number of each", () => {
  const many = [
    ...Array.from({ length: 30 }, (_, i) => task(`r${i}`, `rs${i}`, "not_completed", 1 + (i % 20))),
    ...Array.from({ length: 30 }, (_, i) => task(`c${i}`, `cs${i}`, "completed", 1 + (i % 20))),
  ];
  const picked = pickAbilityEvalRuns(many, new Set(many.slice(0, 30).map((item) => item.taskId)));
  assert.equal(picked.asks.length, ABILITY_EVAL_ASKS);
  assert.equal(picked.controls.length, ABILITY_EVAL_CONTROLS);
  assert.deepEqual(pickAbilityEvalRuns([], new Set()), { asks: [], controls: [] });
});
