import assert from "node:assert/strict";
import { test } from "node:test";
import {
  economicsChange,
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
