import assert from "node:assert/strict";
import { test } from "node:test";
import { issueHomes } from "./place";
import { taskIssuesReportOf } from "./test-support";
import { taskIssuesView } from "./view";

/** Which listed row tells an issue, and the tasks of the issues one row tells. */

const report = taskIssuesReportOf([
  { issue: "error_group:a|x", result: "not_completed", count: 6 },
  { issue: "error_group:a|y", result: "not_completed", count: 2 },
  { issue: "error_group:b|z", result: "completed_after_friction", count: 5 },
  { issue: "missing_ability:book rooms", result: "unknown", count: 2 },
  { issue: null, result: "not_completed", count: 2 },
  { issue: null, result: "completed", count: 85 },
]);
const match = (signalId: string) => ({ signalId, title: signalId, href: "" });
const rows = [
  { key: "loops", memberIds: ["s1", "s2"] },
  { key: "slow", memberIds: ["s3"] },
] as unknown as Parameters<typeof issueHomes>[0][number]["rows"];

test("an issue's home is a listed row that tells it, never one that is not shown", () => {
  assert.deepEqual(
    issueHomes([{ rows }], {
      "error_group:a|x": [match("hidden"), match("s2")],
      "error_group:b|z": [match("hidden")],
    }),
    { "error_group:a|x": { row: "loops", signal: "s2" } },
  );
  assert.deepEqual(issueHomes([{ rows }], undefined), {});
});

test("two issues of one row give it their tasks together, and no task counts twice", () => {
  const home = { row: "loops", signal: "s1" };
  const view = taskIssuesView(
    report,
    {
      "error_group:a|x": home,
      "error_group:a|y": home,
      "error_group:b|z": { row: "slow", signal: "s3" },
    },
    { "missing_ability:book rooms": {} },
  );
  const loops = view.folded.loops;
  assert.equal(loops?.failed, 8);
  assert.equal(loops?.failedShare, 0.8);
  // Read over all their tasks: 90 of 100 completed, then 98.
  assert.deepEqual(loops?.gain?.completion, { from: 0.9, to: 0.98 });
  assert.deepEqual(
    view.rows.map((row) => row.id),
    ["missing_ability:book rooms"],
  );
  // A link to an issue opens its row only when the row tells no other one.
  assert.deepEqual(Object.keys(view.opens), ["error_group:b|z"]);
  assert.ok(view.others.some((row) => row.id === "error_group:a|x" && row.failed === 6));
});

test("a missing ability with a fix is a row, and no failed task is counted under it", () => {
  const [row] = taskIssuesView(report, {}, { "missing_ability:book rooms": {} }).rows;
  assert.deepEqual([row?.id, row?.failed, row?.gain], ["missing_ability:book rooms", 0, null]);
});

test("an issue is a row only with a fix; without one it still opens with its tasks", () => {
  const view = taskIssuesView(report, {}, { "error_group:a|x": {}, "error_group:gone|x": {} });
  assert.deepEqual(
    view.rows.map((row) => row.id),
    ["error_group:a|x"],
  );
  assert.deepEqual(
    view.others.map((row) => [row.id, row.failed + row.slowed]),
    [
      ["missing_ability:book rooms", 0],
      ["error_group:a|y", 2],
      ["error_group:b|z", 5],
    ],
  );
  // The shares do not change with the gate: every task still counts once.
  assert.deepEqual(view.none, taskIssuesView(report).none);
});
