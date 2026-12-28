import assert from "node:assert/strict";
import { test } from "node:test";
import {
  economicsChange,
  type TaskGroup,
  taskEconomics,
} from "@/lib/views/health/task-economics/model";
import { economicsStats, unknownCostReason } from "@/lib/views/health/task-economics/stats";

const group = (result: string, tasks: number, priced = 0, costUsd = 0): TaskGroup => ({
  day: "2026-12-10",
  result,
  tasks,
  pricedTasks: priced,
  costUsd,
});

test("the four numbers with their change against the previous window", () => {
  const totals = taskEconomics([
    group("completed", 60, 60, 6),
    group("completed_after_friction", 20, 20, 2),
    group("not_completed", 20, 20, 2),
  ]);
  const before = taskEconomics([group("completed", 40, 40, 6), group("not_completed", 40, 40, 6)]);
  const stats = economicsStats({
    totals,
    change: economicsChange(totals, before, 10),
    windowDays: 7,
  });
  assert.deepEqual(
    stats.map((stat) => [stat.label, stat.value, stat.delta?.value ?? null, stat.delta?.good]),
    [
      ["Tasks", "100", "+25%", null],
      ["Success rate", "80%", "+30 pts", true],
      ["Successful tasks", "80", "+100%", true],
      // $0.125 now against $0.30 before.
      ["Cost per successful task", "$0.13", "-58%", true],
    ],
  );
  assert.equal(stats[0]?.delta?.label, "vs previous 7 days");
  assert.equal(stats[1]?.hint, "20 after friction");
  assert.equal(stats[3]?.hint, null, "every task priced: nothing to say");
});

test("no change shows when the previous window is too small", () => {
  const totals = taskEconomics([group("completed", 30, 30, 3)]);
  const before = taskEconomics([group("completed", 2, 2, 1)]);
  const stats = economicsStats({
    totals,
    change: economicsChange(totals, before, 10),
    windowDays: 7,
  });
  assert.ok(stats.every((stat) => stat.delta === null));
});

test("an unknown cost shows – and why", () => {
  const unpriced = taskEconomics([group("completed", 5), group("not_completed", 1)]);
  const [, , , cost] = economicsStats({ totals: unpriced, change: null, windowDays: 7 });
  assert.equal(cost?.value, "–");
  assert.equal(cost?.hint, "No task has a price for every model call");

  const onlyFailedPriced = taskEconomics([group("completed", 5), group("not_completed", 1, 1, 2)]);
  assert.equal(unknownCostReason(onlyFailedPriced), "No priced task succeeded");
  assert.equal(unknownCostReason(taskEconomics([])), "No tasks with a result");
});

test("the coverage and the tasks left out show beside the numbers", () => {
  const totals = taskEconomics([
    group("completed", 8, 6, 3),
    group("not_completed", 2, 2, 1),
    group("unknown", 3),
  ]);
  const [traffic, , successful, cost] = economicsStats({ totals, change: null, windowDays: 7 });
  assert.equal(traffic?.hint, "3 with no result left out");
  assert.equal(successful?.hint, "of 10 tasks");
  assert.equal(cost?.value, "$0.67");
  assert.equal(cost?.hint, "Known for 80% of tasks; 2 unpriced left out");
});

test("a rate under 100% never reads as 100%", () => {
  const rate = (good: number, failed: number) =>
    economicsStats({
      totals: taskEconomics([group("completed", good), group("not_completed", failed)]),
      change: null,
      windowDays: 30,
    }).find((stat) => stat.key === "successRate")?.value;
  assert.equal(rate(999, 4), "99%");
  assert.equal(rate(10, 0), "100%");
  assert.equal(rate(2, 1), "67%");
});
