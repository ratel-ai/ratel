import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import {
  IssueCategories,
  type ShownCategory,
} from "@/components/console/health/focused/IssueCategories";
import { IssueTasks } from "@/components/console/health/focused/IssueTasks";
import { GainVisual } from "@/components/console/health/focused/TaskVisuals";
import { pointedRow } from "@/components/console/health/focused/use-pointed-row";
import { RootCauseDetail } from "@/components/console/sentiment/RootCauseDetail";
import type { IssueRow } from "@/lib/views/health/issue-rows";
import { render } from "@/lib/views/tasks/test-support";
import type { ReasonGroupView, ReasonRowView } from "@/lib/views/traces/sentiment/page-links";
import type { IssueGain } from "./gain";
import { hurtsTasks } from "./model";
import type { RootCauseIssues } from "./root-cause-issues";
import type { TaskIssueRow, TaskIssuesView } from "./view";

/** The issues behind failed tasks in the one list, and the way from a root cause to its issue. */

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
  folded: {},
  opens: {},
  partial: false,
  ...over,
});
const health = (key: string) =>
  ({
    key,
    peek: `issue:${key}`,
    memberIds: [key],
    anchors: [],
    kind: "error_loop",
    title: key,
    tone: "fix_now",
    tools: { shown: [], more: 0, count: null },
    figure: { display: "4", caption: "failed calls" },
    fixes: [],
    action: { kind: "turns" },
  }) as unknown as IssueRow;
const errors: ShownCategory = {
  level: "errors",
  label: "Errors",
  lost: 3,
  rates: [],
  rows: [health("loop")],
  issues: 1,
  early: 0,
  healthy: false,
};
const tidying: ShownCategory = {
  ...errors,
  level: "tidying",
  label: "Tidying",
  rows: [health("chain")],
  quiet: true,
};
const draw = (one: TaskIssuesView | null, search = "") =>
  render(
    createElement(IssueCategories, {
      projectId: "p1",
      categories: [errors, tidying],
      complete: true,
      line: "2 issues across 2 tools, worst first.",
      windowLabel: null,
      examplesAllowed: true,
      lockedCount: 0,
      upgradeHref: null,
      dismissed: [],
      tasks: one && {
        view: one,
        fixLinks: {},
        tokensMeasured: false,
        now: "2026-09-03T00:00:00Z",
        turn: null,
      },
    }),
    { search },
  );
const all = (html: string, name: string) =>
  [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map((match) => match[1]);

test("issues known by their tasks join the groups of the one list, and the line counts them", () => {
  const html = draw(
    view({ rows: [row("b", 7, 0), { ...row("d", 2, 4), group: "tools" }, row("s", 0, 3)] }),
  );
  // The group that was there first keeps its place; a new one goes before Tidying.
  assert.deepEqual(all(html, "data-health-category"), ["errors", "tools", "tidying"]);
  const [, errorsPart = "", toolsPart = ""] = html.split("data-health-category=");
  assert.deepEqual(all(errorsPart, "data-task-issue"), ["b", "s"]);
  assert.deepEqual(all(toolsPart, "data-task-issue"), ["d"]);
  assert.match(toolsPart, /aria-expanded="true"/);
  assert.match(html, /5 issues across 2 tools/);
  // The table keeps its columns: what a row does to tasks is in its panel.
  assert.doesNotMatch(html, /Failed tasks/);
});

test("an issue a listed row already tells shows its tasks in that row's panel, never as a second row", () => {
  const html = draw(view({ rows: [], folded: { loop: row("loop", 7, 2) } }));
  assert.deepEqual(all(html, "data-task-issue"), []);
  assert.match(html, /2 issues across 2 tools/);
});

test("until the tasks are matched the list is as it was", () => {
  const html = draw(null);
  assert.deepEqual(all(html, "data-issue-row"), ["loop", "chain"]);
  assert.doesNotMatch(html, /data-task-issue/);
});

const drawTasks = (over: Partial<TaskIssueRow>) =>
  render(
    createElement(IssueTasks, {
      row: { ...row("a", 7, 2), also: 3, ...over },
      totals: { failed: 10, slowed: 10 },
    }),
  );
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const GAIN: IssueGain = {
  completion: { from: 0.84, to: 0.94 },
  cost: { from: 0.02, to: 0.022 },
  coverage: 0.64,
};

test("an issue's panel draws its share of the tasks, and leaves what a fix can gain to the fix", () => {
  const html = drawTasks({ gain: GAIN });
  const said = text(html);
  assert.match(said, /70% 7 \/ of 10 of failed tasks/);
  assert.match(html, /width:70%/);
  assert.match(said, /20% 2 \/ of 10 of tasks completed after friction/);
  assert.doesNotMatch(html, /data-issue-gain|data-cost-change/);
  assert.doesNotMatch(said, /Task completion|Cost per successful task/);
  // The counts stand once, over the bars, and the panel's own traces are the one list.
  assert.doesNotMatch(said, /7 failed tasks|Also seen|See tasks/);
  // Friction alone: nothing about failed tasks.
  assert.doesNotMatch(text(drawTasks({ failed: 0, failedShare: 0 })), /failed task/);
});

test("what a fix can gain: completion as one bar, the cost as one percentage", () => {
  const gainOf = (gain: IssueGain) => render(createElement(GainVisual, { gain }));
  const html = gainOf(GAIN);
  const said = text(html);
  assert.match(said, /Task completion up to 10 pts Now 84% → If fixed 94%/);
  // One bar: what stays, then the part that is won.
  assert.match(
    html,
    /width:84%[^>]*><\/span><span class="[^"]*bg-success[^"]*" style="width:(10|9\.9)/,
  );
  // The cost is one percentage, no bar; it can go up, and says so.
  assert.match(said, /Cost per successful task Higher by at most ↑ 10%/);
  assert.match(html, /data-cost-change="up"/);
  assert.doesNotMatch(said, /\$0\.02/);
  // Both effects say something even when nothing moves.
  assert.match(
    text(gainOf({ ...GAIN, completion: { from: 0.97, to: 0.97 }, cost: null })),
    /Task completion No change Now 97% Cost per successful task No cost data/,
  );
});

test("once a fix shipped, what it changed takes the place of the estimate", () => {
  const said = text(
    drawTasks({
      gain: GAIN,
      measured: {
        fixedAt: "2026-09-02T00:00:00.000Z",
        before: { tasks: 100, failed: 10 },
        since: { tasks: 50, failed: 1 },
      },
    }),
  );
  assert.match(said, /since the fix 8 pts Before the fix 10% → Since the fix 2%/);
  assert.doesNotMatch(said, /If fixed|up to/);
});

test("an issue that hurt no task opens with none of it", () => {
  assert.equal(hurtsTasks(row("c", 0, 0)), false);
  assert.doesNotMatch(draw(view(), "peek=c"), /data-issue-tasks/);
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

test("a row blinks only when Root cause analysis opened it", () => {
  assert.equal(pointedRow(null, "loop", true), "loop");
  assert.equal(pointedRow("chain", "loop", true), "loop");
  // From the list itself, by a link that loaded the page, or on closing: nothing blinks.
  assert.equal(pointedRow(null, "loop", false), null);
  assert.equal(pointedRow(undefined, "loop", true), null);
  assert.equal(pointedRow("loop", null, true), null);
  // The page as it loads points at nothing.
  assert.doesNotMatch(draw(view({ rows: [row("b", 7, 0)] }), "rc=1&peek=b"), /row-blink/);
});
