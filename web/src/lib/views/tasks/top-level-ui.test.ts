import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { TaskGone } from "@/components/console/tasks/TaskGone";
import { TasksView } from "@/components/console/tasks/TasksView";
import type { TaskListModel, TaskRow } from "@/lib/views/tasks/model";
import { PROJECT_ID, render, visibleText } from "@/lib/views/tasks/test-support";

const NOW = new Date("2026-11-01T12:00:00Z");
const ROOT = `/project/${PROJECT_ID}/tasks`;
const ROW: TaskRow = {
  id: "task-a",
  name: "Ship a release",
  description: null,
  icon: "rocket",
  color: "chart-2",
  status: "watch",
  runs: 30,
  share: 1,
  finishRate: 0.8,
  weakest: null,
  correctionsPer100: null,
  topics: null,
  issues: 0,
  fixes: 0,
  fixesHref: "/fixes",
};
const MODEL: TaskListModel = {
  state: "ready",
  blocked: null,
  windowDays: 30,
  readAt: NOW,
  stats: {
    tasks: 2,
    runsInTasks: 40,
    allRuns: 50,
    finishRate: 0.8,
    correctionsPer100: null,
    correctionsWindowDays: null,
    correctionsRecorded: false,
  },
  rows: [ROW, { ...ROW, id: "task-b", name: "Book an inspection", status: "healthy", runs: 10 }],
  unserved: { measured: false, asks: [], runs: 0 },
  readingSince: null,
  excludedRuns: 0,
};

test("top-level Tasks shows one row per task and its status", () => {
  const html = render(
    createElement(TasksView, { projectId: PROJECT_ID, model: MODEL, now: NOW, topLevel: true }),
  );
  assert.deepEqual(
    [...html.matchAll(/data-task-row="([^"]+)"/g)].map((match) => match[1]),
    ["task-a", "task-b"],
  );
  assert.match(html, new RegExp(`href="${ROOT}/task-a"`));
  assert.match(html, /data-task-status="watch"/);
  assert.match(html, /data-task-status="healthy"/);
  assert.doesNotMatch(html, /Agent health<\/a>|data-task-row="unserved"/);
});

test("top-level Tasks shows no table before there is a reading", () => {
  const base = { projectId: PROJECT_ID, model: MODEL, now: NOW, topLevel: true };
  const empty = render(
    createElement(TasksView, { ...base, model: { ...MODEL, state: "no_reading", rows: [] } }),
  );
  assert.match(visibleText(empty), /No tasks yet/);
  assert.doesNotMatch(empty, /<table/);
});

test("a missing top-level task links back to the top-level list", () => {
  const html = render(
    createElement(TaskGone, { projectId: PROJECT_ID, known: true, reading: true, listHref: ROOT }),
  );
  assert.match(html, new RegExp(`href="${ROOT}"`));
  assert.doesNotMatch(html, /\/health\/tasks|Agent health<\/a>/);
});

test("a task named by its tools reads as a chain, and only an exception stands out", () => {
  const html = render(
    createElement(TasksView, {
      projectId: PROJECT_ID,
      model: {
        ...MODEL,
        rows: [
          { ...ROW, name: "list_projects > get_purchase_order > track_material_delivery" },
          { ...ROW, id: "task-b", name: "Book an inspection", status: "healthy" },
        ],
      },
      now: NOW,
      topLevel: true,
    }),
  );
  assert.match(html, /data-tool-chain="3"/);
  assert.match(html, /list_projects<\/span><\/span><span> <span aria-hidden="true"[^>]*>›/);
  // A name of its own stays whole.
  assert.match(
    html,
    /data-tool-chain="1"[^>]*><span><span class="\[overflow-wrap:anywhere\]">Book an inspection</,
  );
  // Healthy: grey words, no icon. Watch: its icon and weight.
  assert.match(html, /data-task-status="healthy" class="[^"]*text-fg-subtle[^"]*">Healthy</);
  assert.match(html, /data-task-status="watch" class="[^"]*font-medium[^"]*"><svg/);
});

test("Tasks says when its reading covers a small part of the runs, and nothing when it covers them", () => {
  const coverage = {
    readAt: NOW.toISOString(),
    windowDays: 30,
    runsRead: 50,
    runsInWindow: 4_000,
    low: true,
  };
  const draw = (model: TaskListModel) =>
    render(createElement(TasksView, { projectId: PROJECT_ID, model, now: NOW, topLevel: true }), {
      pathname: "/",
      search: "",
    });
  const low = draw({ ...MODEL, coverage });
  assert.match(low, /data-reading-coverage="50\/4000"/);
  assert.match(low, /50 of the 4,000 runs in the last 30 days/);
  assert.equal(draw({ ...MODEL, coverage: { ...coverage, low: false } }), draw(MODEL));
});
