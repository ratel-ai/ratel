import assert from "node:assert/strict";
import { test } from "node:test";
import {
  averageDailyTasks,
  type EstimateTask,
  economicsChange,
  fixEstimate,
  statusAverages,
  type TaskGroup,
  taskEconomics,
  taskEconomicsReport,
  windowDaysOf,
} from "@/lib/views/health/task-economics/model";

const group = (
  result: string,
  tasks: number,
  priced = 0,
  costUsd = 0,
  day = "2026-12-10",
): TaskGroup => ({ day, result, tasks, pricedTasks: priced, costUsd });

test("friction counts as success, keeps its own line, and unknown tasks are left out of traffic", () => {
  const numbers = taskEconomics([
    group("completed", 6),
    group("completed_after_friction", 2),
    group("not_completed", 2),
    group("unknown", 5),
  ]);
  assert.equal(numbers.traffic, 10);
  assert.equal(numbers.completed, 6);
  assert.equal(numbers.friction, 2);
  assert.equal(numbers.failed, 2);
  assert.equal(numbers.successful, 8);
  assert.equal(numbers.successRate, 0.8);
  assert.equal(numbers.unknown, 5);
});

test("the spend of failed tasks counts in the cost per successful task", () => {
  const numbers = taskEconomics([
    group("completed", 2, 2, 1),
    group("completed_after_friction", 2, 2, 2),
    group("not_completed", 4, 4, 5),
  ]);
  assert.equal(numbers.spendUsd, 8);
  assert.equal(numbers.costPerSuccess, 2, "$8 over 4 successful tasks");
});

test("unpriced tasks are left out of both sides of the cost, and the coverage says how many were priced", () => {
  const numbers = taskEconomics([
    // 4 completed, 1 of them priced at $3: the 3 unpriced add no spend and no success.
    group("completed", 4, 1, 3),
    // 2 failed, both priced at $1 in all.
    group("not_completed", 2, 2, 1),
  ]);
  assert.equal(numbers.successful, 4);
  assert.equal(numbers.pricedTasks, 3);
  assert.equal(numbers.pricedSuccessful, 1);
  assert.equal(numbers.spendUsd, 4);
  assert.equal(numbers.costPerSuccess, 4);
  assert.equal(numbers.coverage, 0.5);
});

test("no success or no priced task gives null, never 0", () => {
  const noSuccess = taskEconomics([group("not_completed", 3, 3, 2)]);
  assert.equal(noSuccess.successRate, 0);
  assert.equal(noSuccess.costPerSuccess, null);

  const unpriced = taskEconomics([group("completed", 3)]);
  assert.equal(unpriced.costPerSuccess, null);
  assert.equal(unpriced.spendUsd, null);
  assert.equal(unpriced.coverage, 0);

  const pricedFailuresOnly = taskEconomics([
    group("completed", 3),
    group("not_completed", 1, 1, 2),
  ]);
  assert.equal(pricedFailuresOnly.costPerSuccess, null, "no priced success");

  const empty = taskEconomics([]);
  assert.equal(empty.traffic, 0);
  assert.equal(empty.successRate, null);
  assert.equal(empty.costPerSuccess, null);
  assert.equal(empty.coverage, null);
});

test("a small previous window gives no change, and neither does a small current one", () => {
  const big = taskEconomics([group("completed", 8, 8, 8), group("not_completed", 2, 2, 2)]);
  const small = taskEconomics([group("completed", 3, 3, 6)]);
  assert.equal(economicsChange(big, small, 5), null);
  assert.equal(economicsChange(small, big, 5), null);

  const before = taskEconomics([
    group("completed", 4, 4, 4),
    group("completed_after_friction", 1, 1, 1),
    group("not_completed", 5, 5, 5),
  ]);
  const change = economicsChange(big, before, 5);
  assert.ok(change);
  assert.equal(change.traffic, 0);
  assert.ok(Math.abs((change.successRate ?? 0) - 0.3) < 1e-9, "points, 0.8 - 0.5");
  assert.ok(Math.abs((change.successful ?? 0) - 0.6) < 1e-9, "8 over 5");
  assert.ok(Math.abs((change.costPerSuccess ?? 0) - -0.375) < 1e-9, "$1.25 over $2");
});

test("windowDaysOf lists every UTC day the window touches", () => {
  assert.deepEqual(
    windowDaysOf(new Date("2026-12-08T15:00:00Z"), new Date("2026-12-10T03:00:00Z")),
    ["2026-12-08", "2026-12-09", "2026-12-10"],
  );
});

test("the report: days and intents add up to the totals, empty days are zero, notes say what was left out", () => {
  const groups = [
    group("completed", 3, 3, 3, "2026-12-08"),
    group("not_completed", 1, 1, 1, "2026-12-08"),
    group("unknown", 2, 0, 0, "2026-12-08"),
    group("completed_after_friction", 2, 0, 0, "2026-12-10"),
  ];
  const intentTasks = [
    { taskId: "t1", result: "completed", priced: true, costUsd: 1 },
    { taskId: "t2", result: "completed", priced: true, costUsd: 1 },
    { taskId: "t3", result: "completed", priced: true, costUsd: 1 },
    { taskId: "t4", result: "not_completed", priced: true, costUsd: 1 },
    { taskId: "t5", result: "completed_after_friction", priced: false, costUsd: null },
    { taskId: "t6", result: "completed_after_friction", priced: null, costUsd: null },
  ];
  const intentOf = new Map([
    ["t1", { id: "i1", label: "Book a room" }],
    ["t2", { id: "i1", label: "Book a room" }],
    ["t4", { id: "i2", label: "Cancel" }],
  ]);
  const report = taskEconomicsReport({
    windowDays: 7,
    from: new Date("2026-12-08T00:00:00Z"),
    to: new Date("2026-12-10T12:00:00Z"),
    groups,
    previousGroups: [],
    intentTasks,
    intentOf,
    capped: false,
    minTasks: 5,
  });

  assert.equal(report.totals.traffic, 6);
  assert.equal(report.totals.unknown, 2);
  assert.deepEqual(
    report.days.map((day) => [day.day, day.traffic]),
    [
      ["2026-12-08", 4],
      ["2026-12-09", 0],
      ["2026-12-10", 2],
    ],
  );
  const sum = (rows: ReadonlyArray<{ traffic: number; successful: number; pricedTasks: number }>) =>
    rows.reduce(
      (acc, row) => [acc[0] + row.traffic, acc[1] + row.successful, acc[2] + row.pricedTasks],
      [0, 0, 0],
    );
  const totals = [report.totals.traffic, report.totals.successful, report.totals.pricedTasks];
  assert.deepEqual(sum(report.days), totals);
  assert.deepEqual(sum(report.intents), totals);
  assert.deepEqual(
    report.intents.map((row) => [row.id, row.label, row.traffic]),
    [
      [null, "No intent", 3],
      ["i1", "Book a room", 2],
      ["i2", "Cancel", 1],
    ],
  );
  assert.equal(report.previous, null);
  assert.equal(report.change, null);
  assert.deepEqual(
    report.notes.map((note) => note.kind),
    ["unknown_left_out", "unpriced_left_out", "no_comparison"],
  );
});

test("the report compares with the previous window when both are big enough, and says when intents are capped", () => {
  const report = taskEconomicsReport({
    windowDays: 1,
    from: new Date("2026-12-10T00:00:00Z"),
    to: new Date("2026-12-11T00:00:00Z"),
    groups: [group("completed", 5, 5, 5)],
    previousGroups: [group("completed", 4, 4, 2), group("not_completed", 1, 1, 2)],
    intentTasks: [{ taskId: "t1", result: "completed", priced: true, costUsd: 1 }],
    intentOf: new Map(),
    capped: true,
    minTasks: 5,
  });
  assert.ok(report.previous);
  assert.ok(report.change);
  assert.ok(Math.abs((report.change.successRate ?? 0) - 0.2) < 1e-9);
  assert.equal(report.capped, true);
  assert.deepEqual(
    report.notes.map((note) => note.kind),
    ["intents_capped"],
  );
});

const task = (taskId: string, result: string, costUsd: number | null = null): EstimateTask => ({
  taskId,
  result,
  priced: costUsd !== null,
  costUsd: costUsd ?? 0,
});
const FRICTION = "completed_after_friction";

test("a fix completes its failed tasks at the usual cost of a task without friction", () => {
  const tasks = [
    task("a", "completed", 1),
    task("b", "completed", 3),
    task("c", FRICTION, 6),
    task("d", "not_completed", 8),
    task("e", "not_completed", 2),
    task("u", "unknown", 50),
  ];
  const one = fixEstimate(tasks, new Set(["d"]));
  assert.deepEqual([one.now.successRate, one.now.costPerSuccess], [3 / 5, 20 / 3]);
  // d now costs 2, as a and b do on average: 1 + 3 + 6 + 2 + 2 over 4 successes.
  assert.deepEqual([one.after.successRate, one.after.costPerSuccess], [4 / 5, 14 / 4]);

  // Friction only: the completion stays, the cost falls.
  const slowed = fixEstimate(tasks, new Set(["c"]));
  assert.equal(slowed.after.successRate, slowed.now.successRate);
  assert.equal(slowed.after.costPerSuccess, 16 / 3);

  // Two fixes that share a task are one set: the task counts once.
  const union = fixEstimate(tasks, new Set([...["c", "d"], ...["d", "e"]]));
  assert.deepEqual([union.after.successRate, union.after.costPerSuccess], [1, 10 / 5]);
});

test("a fix can make a successful task cost more: cheap failures become whole tasks", () => {
  const { now, after } = fixEstimate(
    [task("a", "completed", 10), task("b", FRICTION, 1), task("c", "not_completed", 0)],
    new Set(["b", "c"]),
  );
  assert.equal(now.costPerSuccess, 11 / 2);
  assert.equal(after.costPerSuccess, 10);
});

test("unpriced tasks stay out of the cost, and with nothing to price a fixed task the cost is unknown", () => {
  const partly = fixEstimate(
    [task("a", "completed", 2), task("b", "not_completed"), task("c", "not_completed", 4)],
    new Set(["b", "c"]),
  );
  assert.equal(partly.after.successRate, 1);
  assert.equal(partly.after.costPerSuccess, 4 / 2);
  assert.equal(partly.after.coverage, 2 / 3);

  const none = fixEstimate([task("a", "completed"), task("b", "not_completed")], new Set(["b"]));
  assert.deepEqual([none.now.costPerSuccess, none.after.costPerSuccess], [null, null]);
  assert.equal(none.after.successRate, 1);
  // The only priced success had friction: no usual cost.
  const friction = fixEstimate(
    [task("a", FRICTION, 5), task("b", "not_completed", 1)],
    new Set(["b"]),
  );
  assert.equal(friction.now.costPerSuccess, 6);
  assert.equal(friction.after.costPerSuccess, null);
});

test("a completed or unknown task is never changed by a fix", () => {
  const tasks = [task("a", "completed", 1), task("u", "unknown", 9)];
  const { now, after } = fixEstimate(tasks, new Set(["a", "u", "gone"]));
  assert.deepEqual(after, now);
});

test("tasks a day: from the first day with a task, over the window's days at most", () => {
  const days = (counts: number[]) => ({
    totals: { ...taskEconomics([]), traffic: counts.reduce((sum, n) => sum + n, 0) },
    days: counts.map((traffic, i) => ({ ...taskEconomics([]), traffic, day: `d${i}` })),
  });
  // A 7-day window touches 8 UTC days.
  const full = days([4, 10, 10, 10, 10, 10, 10, 6]);
  assert.equal(averageDailyTasks({ ...full, windowDays: 7 }), 10);
  // An agent that sent its first task 4 days ago; the quiet day after that counts.
  const late = days([0, 0, 0, 0, 10, 0, 20, 10]);
  assert.equal(averageDailyTasks({ ...late, windowDays: 7 }), 10);
  assert.equal(averageDailyTasks({ ...days([0, 0]), windowDays: 1 }), null);
});

test("the notes say how many sessions have no result, and that no model checked the answers", () => {
  const report = (over: Partial<Parameters<typeof taskEconomicsReport>[0]>) =>
    taskEconomicsReport({
      windowDays: 1,
      from: new Date("2026-12-10T00:00:00Z"),
      to: new Date("2026-12-11T00:00:00Z"),
      groups: [{ day: "2026-12-10", result: "completed", tasks: 3, pricedTasks: 3, costUsd: 1 }],
      previousGroups: [],
      intentTasks: [],
      intentOf: new Map(),
      capped: false,
      minTasks: 1,
      ...over,
    });
  const kinds = (over: Parameters<typeof report>[0]) => report(over).notes.map((note) => note.kind);
  const short = { sessions: { seen: 5, withResult: 3 }, modelChecked: 0 };
  assert.deepEqual(kinds(short), [
    "sessions_without_result",
    "answers_not_checked",
    "no_comparison",
  ]);
  assert.match(report(short).notes[0]!.text, /^2 sessions of 5 /);
  assert.deepEqual(kinds({ sessions: { seen: 3, withResult: 3 }, modelChecked: 2 }), [
    "no_comparison",
  ]);
  // Not read is not zero.
  assert.deepEqual(kinds({ sessions: null, modelChecked: null }), ["no_comparison"]);
});

test("averages by status: tool calls over every task, cost over the priced ones only", () => {
  const groups = [
    group("completed", 4, 2, 1),
    group("completed", 6, 3, 1.5, "2026-12-11"),
    group("completed_after_friction", 2, 2, 3),
    group("unknown", 9, 9, 90),
  ];
  const calls = new Map([
    ["completed", 15],
    ["unknown", 500],
  ]);
  assert.deepEqual(statusAverages(groups, calls), [
    { status: "completed", tasks: 10, toolCalls: 1.5, costUsd: 0.5 },
    // Its tasks made no call, but the agent sends them: a real 0.
    { status: "completed_after_friction", tasks: 2, toolCalls: 0, costUsd: 1.5 },
    { status: "not_completed", tasks: 0, toolCalls: null, costUsd: null },
  ]);
});

test("averages by status: no price and no tool call in the window give no number, never 0", () => {
  const [completed] = statusAverages([group("completed", 3)], new Map([["unknown", 4]]));
  assert.deepEqual(completed, { status: "completed", tasks: 3, toolCalls: null, costUsd: null });
});
