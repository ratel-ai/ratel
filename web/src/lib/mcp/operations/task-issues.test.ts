import assert from "node:assert/strict";
import { test } from "node:test";
import { fixFirst } from "@/lib/views/health/task-issues/fix-first";
import { gainText, rateText } from "@/lib/views/health/task-issues/gain";
import { taskIssuesReportOf } from "@/lib/views/health/task-issues/test-support";
import { taskIssuesView } from "@/lib/views/health/task-issues/view";
import { fixFirstView, issueTasksView, taskTotalsView } from "./task-issues";

/** What MCP says of the tasks behind issues is what the console says, from one report. */

const REPORT = taskIssuesReportOf([
  { issue: null, result: "completed", count: 80 },
  { issue: "missing_ability:rentals", result: "not_completed", count: 12 },
  { issue: "error_group:track|boom", result: "not_completed", count: 6 },
  { issue: "error_group:track|boom", result: "completed_after_friction", count: 9, costUsd: 0.05 },
  { issue: null, result: "not_completed", count: 2 },
  { issue: null, result: "completed_after_friction", count: 3 },
]);

test("each issue has the console's link, tasks, shares and estimate", () => {
  const fixes = Object.fromEntries([...REPORT.counts.issues.keys()].map((id) => [id, {}]));
  const view = taskIssuesView(REPORT, {}, fixes);
  assert.equal(view.rows.length, 2);
  for (const row of view.rows) {
    const { href, taskImpact } = issueTasksView(REPORT, row.id);
    assert.match(href ?? "", new RegExp(`peek=${encodeURIComponent(row.id)}$`));
    assert.ok(taskImpact && "fixGain" in taskImpact);
    assert.deepEqual(
      [taskImpact.failed, taskImpact.slowedDown, taskImpact.alsoSeenIn],
      [row.failed, row.slowed, row.also],
    );
    assert.equal(rateText(taskImpact.failedShare ?? 0), rateText(row.failedShare));
    assert.equal(rateText(taskImpact.slowedDownShare ?? 0), rateText(row.slowedShare));
    assert.equal(taskImpact.fixGain?.text, row.gain ? gainText(row.gain) : null);
    assert.match(taskImpact.fixGain?.text ?? "", /up to/);
  }
  // The shares and the tasks with no issue are all of them.
  const totals = taskTotalsView(REPORT);
  assert.equal(
    view.rows.reduce((sum, row) => sum + row.failed, 0) + totals.noIssue.failed,
    totals.failed,
  );
  assert.equal(
    view.rows.reduce((sum, row) => sum + row.slowed, 0) + totals.noIssue.slowedDown,
    totals.slowedDown,
  );
});

test("an issue that hurts no task has its link and no task numbers; with no report, nothing", () => {
  assert.deepEqual(Object.keys(issueTasksView(REPORT, "chained_calls:a")), ["href"]);
  assert.deepEqual(issueTasksView(null, "chained_calls:a"), {});
});

test("a shipped fix is measured, not estimated", () => {
  const measured = {
    fixedAt: "2026-09-01T00:00:00.000Z",
    before: { tasks: 50, failed: 6 },
    since: { tasks: 40, failed: 1 },
  };
  const id = "error_group:track|boom";
  const { taskImpact } = issueTasksView({ ...REPORT, measured: new Map([[id, measured]]) }, id);
  assert.ok(taskImpact && !("fixGain" in taskImpact));
  assert.match(taskImpact.sinceFix?.text ?? "", /failed 1 of 40/);
});

test("fixFirst names the issues behind most failed tasks", () => {
  const message = fixFirst(REPORT);
  const view = fixFirstView(REPORT);
  assert.equal(view?.text, message?.text);
  assert.deepEqual(view?.issues, message?.issues);
  assert.equal(fixFirstView(taskIssuesReportOf([])), null);
});
