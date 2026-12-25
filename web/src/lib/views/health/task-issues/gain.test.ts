import assert from "node:assert/strict";
import { test } from "node:test";
import { gainPoints, gainText, issueGain, measuredTasks, measuredText } from "./gain";
import type { TaskIssue } from "./model";

/** What fixing issues can gain, recomputed here from the tasks. */

const day = (n: number) => new Date(Date.UTC(2026, 8, n));
const tasks = (
  count: number,
  result: string,
  issue: string | null,
  cost: number | null,
  endedAt = day(1),
) =>
  Array.from({ length: count }, (_, n) => ({
    taskId: `${result}-${issue}-${endedAt.getTime()}-${n}`,
    result,
    priced: cost !== null,
    storedCostUsd: cost,
    endedAt,
    issue,
  }));
type Made = ReturnType<typeof tasks>;
const matchedOf = (list: Made) =>
  new Map(
    list.flatMap((task): [string, TaskIssue][] =>
      task.issue ? [[task.taskId, { main: task.issue, also: ["seen"] }]] : [],
    ),
  );
const gainOf = (list: Made, ...ids: string[]) => issueGain(list, matchedOf(list), new Set(ids));
const FRICTION = "completed_after_friction";

const WINDOW = [
  ...tasks(80, "completed", null, 0.02),
  ...tasks(4, FRICTION, "a", 0.05),
  ...tasks(10, "not_completed", "a", 0.01),
  ...tasks(6, "not_completed", "b", 0.03),
  ...tasks(9, "unknown", null, 9),
];

test("one issue: its failed tasks complete, and each hurt task costs the usual task", () => {
  const gain = gainOf(WINDOW, "a");
  assert.ok(gain?.completion && gain.cost);
  assert.equal(gain.completion.from, 84 / 100);
  assert.equal(gain.completion.to, 94 / 100);
  const now = (80 * 0.02 + 4 * 0.05 + 10 * 0.01 + 6 * 0.03) / 84;
  const after = (80 * 0.02 + 14 * 0.02 + 6 * 0.03) / 94;
  assert.ok(Math.abs(gain.cost.from - now) < 1e-12);
  assert.ok(Math.abs(gain.cost.to - after) < 1e-12);
  assert.equal(
    gainText(gain),
    "Task completion up to 94% (from 84%), cost per successful task up to 11.5% lower ($0.0248 to $0.0219).",
  );
});

test("several issues are one set of tasks, and an issue only seen in a task gains nothing", () => {
  assert.equal(gainOf(WINDOW, "a", "b")?.completion?.to, 1);
  assert.equal(gainOf(WINDOW, "seen"), null);
});

test("friction only: completion stays, the cost moves; it can also go up", () => {
  const down = gainOf(
    [...tasks(10, "completed", null, 0.02), ...tasks(5, FRICTION, "a", 0.05)],
    "a",
  );
  assert.deepEqual(down?.completion, { from: 1, to: 1 });
  assert.equal(
    gainText(down!),
    "Task completion stays at 100%, cost per successful task up to 33.3% lower ($0.0300 to $0.0200).",
  );
  const up = gainOf([...tasks(10, "completed", null, 0.2), ...tasks(5, FRICTION, "a", 0.05)], "a");
  assert.match(gainText(up!), /up to 33\.3% higher \(\$0\.1500 to \$0\.2000\)/);
});

test("no priced task: the completion alone; some unpriced: the coverage shows", () => {
  const none = gainOf(
    [...tasks(5, "completed", null, null), ...tasks(5, "not_completed", "a", null)],
    "a",
  );
  assert.equal(none?.cost, null);
  assert.equal(gainText(none!), "Task completion up to 100% (from 50%).");
  const some = gainOf([...WINDOW, ...tasks(25, "completed", null, null)], "a");
  assert.match(gainText(some!), /The cost is known for 80% of tasks\.$/);
});

test("few failed tasks have an estimate too: every issue that hurt a task says something", () => {
  const few = gainOf(
    [...tasks(98, "completed", null, 0.02), ...tasks(2, "not_completed", "a", 0.02)],
    "a",
  );
  assert.deepEqual(few?.completion, { from: 0.98, to: 1 });
  assert.match(gainText(few!), /^Task completion up to 100% \(from 98%\), cost/);
});

test("after a fix, the failed tasks before and since, when both sides have enough tasks", () => {
  const list = [
    ...tasks(90, "completed", null, 0.02, day(1)),
    ...tasks(10, "not_completed", "a", 0.02, day(2)),
    ...tasks(49, "completed", null, 0.02, day(5)),
    ...tasks(1, "not_completed", "a", 0.02, day(6)),
  ];
  const measure = (minTasks: number) => measuredTasks(list, matchedOf(list), "a", day(4), minTasks);
  const read = measure(50);
  assert.deepEqual(
    [read?.before, read?.since],
    [
      { tasks: 100, failed: 10 },
      { tasks: 50, failed: 1 },
    ],
  );
  assert.equal(
    measuredText(read!),
    "Since the fix it failed 1 of 50 tasks (2%). Before: 10 of 100 (10%).",
  );
  assert.equal(measure(51), null);
});

test("a tested fix counts only the share of the asks its test solved, and says about", () => {
  const all = gainOf(WINDOW, "a")!;
  const half = issueGain(WINDOW, matchedOf(WINDOW), new Set(["a"]), { solved: 4, of: 8 })!;
  assert.ok(Math.abs(half.completion!.to - 0.89) < 1e-12);
  // Half of the ten failed tasks and half of the slowed-down ones, at the usual cost.
  const spend = 80 * 0.02 + 6 * 0.03 + (4 * 0.05 + 10 * 0.01) / 2 + (14 * 0.02) / 2;
  assert.ok(Math.abs(half.cost!.to - spend / 89) < 1e-12);
  assert.match(
    gainText(half),
    /^Task completion about 89% \(from 84%\), cost per successful task about /,
  );
  const whole = issueGain(WINDOW, matchedOf(WINDOW), new Set(["a"]), { solved: 8, of: 8 })!;
  assert.ok(Math.abs(whole.completion!.to - all.completion!.to) < 1e-12);
  assert.ok(Math.abs(whole.cost!.to - all.cost!.to) < 1e-12);
});

test("the points are the difference of the two rates as they read", () => {
  assert.equal(gainPoints({ from: 0.8964, to: 0.9187 }), 2.3);
  assert.equal(gainPoints({ from: 0.9, to: 0.9 }), 0);
});
