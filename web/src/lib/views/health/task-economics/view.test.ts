import assert from "node:assert/strict";
import { test } from "node:test";
import { type TaskGroup, taskEconomicsReport } from "@/lib/views/health/task-economics/model";
import {
  economicsDays,
  economicsIntentRows,
  sortIntentRows,
} from "@/lib/views/health/task-economics/view";

const group = (day: string, result: string, tasks: number, priced = 0, costUsd = 0): TaskGroup => ({
  day,
  result,
  tasks,
  pricedTasks: priced,
  costUsd,
});

const task = (taskId: string, result: string, costUsd: number | null = null) => ({
  taskId,
  result,
  priced: costUsd !== null,
  costUsd,
});

function report() {
  return taskEconomicsReport({
    windowDays: 3,
    from: new Date("2026-12-10T00:00:00Z"),
    to: new Date("2026-12-13T00:00:00Z"),
    groups: [
      group("2026-12-10", "completed", 4, 4, 2),
      // A day with tasks but none priced: a rate, no cost.
      group("2026-12-12", "completed", 1),
      group("2026-12-12", "not_completed", 1),
    ],
    previousGroups: [],
    intentTasks: [
      task("a", "completed", 1),
      task("b", "not_completed", 1),
      task("c", "completed"),
      task("d", "completed", 3),
      task("e", "completed", 1),
      task("f", "completed", 1),
      task("g", "completed", 1),
    ],
    intentOf: new Map([
      ["a", { id: "i-refund", label: "Refund" }],
      ["b", { id: "i-refund", label: "Refund" }],
      ["c", { id: "i-ship", label: "Shipping" }],
      ["d", { id: "i-ship", label: "Shipping" }],
    ]),
    capped: false,
    minTasks: 10,
  });
}

test("a day with no task or no cost is a gap, never 0", () => {
  const days = economicsDays(report());
  assert.deepEqual(
    days.map((day) => [day.day, day.successRate, day.costPerSuccess]),
    [
      ["2026-12-10", 1, 0.5],
      ["2026-12-11", null, null],
      ["2026-12-12", 0.5, null],
    ],
  );
});

test("an N-day window draws N days: its first, partial day is not drawn", () => {
  const over = (windowDays: number) =>
    economicsDays(
      taskEconomicsReport({
        windowDays,
        from: new Date(Date.UTC(2026, 11, 13 - windowDays, 15)),
        to: new Date("2026-12-13T15:00:00Z"),
        groups: [],
        previousGroups: [],
        intentTasks: [],
        intentOf: new Map(),
        capped: false,
        minTasks: 1,
      }),
    ).map((day) => day.day);
  assert.equal(over(30).length, 30);
  assert.deepEqual([over(7).length, over(7)[0], over(7).at(-1)], [7, "2026-12-07", "2026-12-13"]);
  assert.deepEqual(over(1), ["2026-12-12", "2026-12-13"], "a one-day window keeps both its days");
});

test("each intent opens Root cause analysis narrowed to it, No intent too", () => {
  const rows = economicsIntentRows("p1", report(), 7);
  const refund = rows.find((row) => row.key === "i-refund");
  const none = rows.find((row) => !row.named);
  assert.match(refund?.href ?? "", /intent=i-refund/);
  assert.match(refund?.href ?? "", /days=7/);
  assert.equal(none?.label, "No intent");
  assert.match(none?.href ?? "", /intent=none/);
});

test("No intent is last by default, even with the most tasks", () => {
  const rows = sortIntentRows(economicsIntentRows("p1", report(), 7), null);
  assert.deepEqual(
    rows.map((row) => row.label),
    ["Refund", "Shipping", "No intent"],
  );
});

test("the table sorts by each column, a row with no value last either way", () => {
  const rows = economicsIntentRows("p1", report(), 7);
  const order = (id: "label" | "traffic" | "successRate" | "costPerSuccess", asc: boolean) =>
    sortIntentRows(rows, { id, direction: asc ? "asc" : "desc" }).map((row) => row.label);
  assert.deepEqual(order("label", true), ["No intent", "Refund", "Shipping"]);
  assert.deepEqual(order("traffic", false), ["No intent", "Refund", "Shipping"]);
  assert.deepEqual(order("successRate", true), ["Refund", "No intent", "Shipping"]);
  // Shipping: $3 over 1 priced success; Refund: $2 over 1; No intent: $3 over 3.
  assert.deepEqual(order("costPerSuccess", false), ["Shipping", "Refund", "No intent"]);
  assert.deepEqual(order("costPerSuccess", true), ["No intent", "Refund", "Shipping"]);
});
