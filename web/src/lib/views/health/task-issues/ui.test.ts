import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { IssueTasks } from "@/components/console/health/focused/IssueTasks";
import { TaskIssueList } from "@/components/console/health/focused/TaskIssueList";
import { RootCauseDetail } from "@/components/console/sentiment/RootCauseDetail";
import { render } from "@/lib/views/tasks/test-support";
import type { ReasonGroupView, ReasonRowView } from "@/lib/views/traces/sentiment/page-links";
import { hurtsTasks } from "./model";
import type { RootCauseIssues } from "./root-cause-issues";
import type { TaskIssueRow, TaskIssuesView } from "./view";

/** The issues behind failed tasks as drawn, and the way from a root cause to its issue. */

const row = (id: string, failed: number, slowed: number): TaskIssueRow =>
  ({
    id,
    kind: "error_group",
    group: "errors",
    title: `Issue ${id}`,
    sessions: 5,
    failed,
    slowed,
    also: 0,
    failedShare: failed / 10,
    slowedShare: slowed / 10,
    gain: null,
    measured: null,
    tasks: { failed: [], slowed: [] },
    issue: null,
    ability: null,
  }) as TaskIssueRow;
const view = (over: Partial<TaskIssuesView> = {}): TaskIssuesView => ({
  projectId: "p1",
  windowDays: 30,
  rows: [row("b", 7, 0), row("a", 2, 4)],
  others: [row("c", 0, 0)],
  failed: 10,
  slowed: 10,
  none: { failed: 1, slowed: 6, failedShare: 0.1, slowedShare: 0.6 },
  partial: false,
  ...over,
});
const draw = (one: TaskIssuesView) =>
  render(
    createElement(TaskIssueList, {
      view: one,
      fixLinks: {},
      tokensMeasured: false,
      now: "2026-09-03T00:00:00Z",
    }),
  );

test("the list has the issues that hurt tasks, most failed tasks first, and says how many have none", () => {
  const html = draw(view());
  assert.deepEqual(
    [...html.matchAll(/data-task-issue="([^"]+)"/g)].map((match) => match[1]),
    ["b", "a"],
  );
  assert.match(html, /1 failed task and 6 slowed-down tasks have no issue here\./);
  assert.match(html, /70%/);
  assert.doesNotMatch(html, /partial/);
  assert.match(draw(view({ partial: true })), /these numbers are partial/);
  // No task was hurt: no list.
  assert.doesNotMatch(draw(view({ rows: [] })), /data-task-issues/);
});

const drawTasks = (over: Partial<TaskIssueRow>) =>
  render(
    createElement(IssueTasks, {
      row: { ...row("a", 7, 2), also: 3, ...over },
      totals: { failed: 10, slowed: 10 },
      now: "2026-09-03T00:00:00Z",
      onOpenTurn: (() => undefined) as never,
    }),
  );

test("an issue's panel says its share, its tasks and what a fix can gain", () => {
  const gain = "Task completion up to 94% (from 84%).";
  const html = drawTasks({ gain });
  assert.match(html, /70%/);
  assert.match(html, /of failed tasks <[^>]*>\(7 of 10\)/);
  assert.match(html, /20%/);
  assert.match(html, /Failed 7 tasks/);
  assert.match(html, /Slowed down 2 tasks/);
  assert.match(html, /Also seen in 3 tasks/);
  assert.match(html, /Fix this:<\/span> task completion up to 94%/);
  // Once a fix shipped, what it changed takes the place of the estimate.
  const after = drawTasks({ gain, measured: "Since the fix it failed 1 of 50 tasks (2%)." });
  assert.match(after, /Since the fix it failed 1 of 50/);
  assert.doesNotMatch(after, /Fix this/);
  // Friction alone: nothing about failed tasks.
  assert.doesNotMatch(drawTasks({ failed: 0, failedShare: 0 }), /failed tasks|Failed/);
});

test("an issue that hurt no task opens with none of it", () => {
  assert.equal(hurtsTasks(row("c", 0, 0)), false);
  const html = render(
    createElement(TaskIssueList, {
      view: view(),
      fixLinks: {},
      tokensMeasured: false,
      now: "2026-09-03T00:00:00Z",
    }),
    { search: "peek=c" },
  );
  assert.doesNotMatch(html, /data-issue-tasks/);
});

const settled = (value: RootCauseIssues | null) =>
  Object.assign(Promise.resolve(value), { status: "fulfilled", value });
const group = { key: "not_completed:failed_call", tasks: 3, result: "not_completed", label: "x" };
const cause = {
  key: "tool_fault|track",
  cause: "tool_fault",
  tool: "track",
  tasks: 3,
  examples: [],
};
const detail = (issues: RootCauseIssues | null) =>
  render(
    createElement(RootCauseDetail, {
      group: group as unknown as ReasonGroupView,
      row: cause as unknown as ReasonRowView,
      now: "2026-09-03T00:00:00Z",
      issues: settled(issues),
      onOpenTurn: (() => undefined) as never,
    }),
  );

test("a root cause links to its issue, and shows no link when none is listed or the read failed", () => {
  const html = detail({
    "not_completed:failed_call:tool_fault|track": [
      {
        id: "error_group:x",
        title: "Tool error · track",
        tasks: 2,
        href: "/h?peek=error_group%3Ax",
      },
    ],
  });
  assert.match(html, /href="\/h\?peek=error_group%3Ax"[^>]*>Tool error · track/);
  assert.match(html, /2 tasks/);
  assert.doesNotMatch(detail({}), /data-root-cause-issues/);
  assert.doesNotMatch(detail(null), /data-root-cause-issues/);
});
