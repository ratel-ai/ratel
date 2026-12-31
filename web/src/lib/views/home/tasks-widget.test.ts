import assert from "node:assert/strict";
import { test } from "node:test";
import { WIDGET_DATA } from "@/lib/mcp/operations/overview";
import { numbersView } from "@/lib/mcp/operations/task-economics";
import { type TaskGroup, taskEconomicsReport } from "@/lib/views/health/task-economics/model";
import { economicsStats } from "@/lib/views/health/task-economics/stats";
import {
  type FocusedOverviewData,
  type FocusedReads,
  loadFocusedOverview,
  loadTasks,
  overviewAt,
} from "@/lib/views/home/focused-load";
import { defaultLayout, offeredWidgets } from "@/lib/views/overview-layout/domain/layout";

const NOW = new Date("2026-11-24T12:00:00.000Z");
const PROJECT = { id: "p1", name: "Support bot", slug: "support-bot", isDemo: false };
const ORGANIZATION = { id: "o1" } as Parameters<typeof loadFocusedOverview>[0]["organization"];
const LIMITS = {
  agentHealthSignalsShown: Number.POSITIVE_INFINITY,
  agentHealthEvidenceTurns: 3,
  agentHealthWindowDays: 90,
};

const group = (result: string, tasks: number, priced = 0, costUsd = 0): TaskGroup => ({
  day: "2026-11-20",
  result,
  tasks,
  pricedTasks: priced,
  costUsd,
});

/** What Agent health's loader gives for the window. */
function report(windowDays: number) {
  return taskEconomicsReport({
    windowDays,
    from: new Date(NOW.getTime() - windowDays * 86_400_000),
    to: NOW,
    groups: [group("completed", 30, 30, 3), group("not_completed", 10, 5, 1), group("unknown", 2)],
    previousGroups: [group("completed", 20, 20, 4), group("not_completed", 20, 20, 4)],
    intentTasks: [],
    intentOf: new Map(),
    capped: false,
    minTasks: 10,
  });
}

function at(asked: number[]) {
  const reads = {
    taskEconomics: async (scope, windowDays) => {
      assert.equal(scope.projectId, PROJECT.id);
      asked.push(windowDays);
      return report(windowDays);
    },
  } as Partial<FocusedReads> as FocusedReads;
  return overviewAt({
    content: "allowed",
    project: PROJECT,
    organization: ORGANIZATION,
    window: 30,
    now: NOW,
    reads,
    limits: LIMITS,
  });
}

test("the widget shows the same numbers as Agent health for the same window", async () => {
  const asked: number[] = [];
  const tasks = await loadTasks(at(asked));
  assert.notEqual(tasks, "failed");
  if (tasks === "failed") return;
  // Agent health's window, as Agent health reads it.
  assert.deepEqual(asked, [30]);
  assert.equal(tasks.windowDays, 30);
  assert.match(tasks.href, /\/project\/p1\/health/);
  const health = report(30);
  assert.deepEqual(tasks.totals, health.totals);
  assert.deepEqual(economicsStats(tasks), economicsStats(health));
});

test("a failed read shows as failed, never as no tasks", async () => {
  const failing = overviewAt({
    content: "allowed",
    project: PROJECT,
    organization: ORGANIZATION,
    window: 7,
    now: NOW,
    reads: {
      taskEconomics: async () => {
        throw new Error("down");
      },
    } as Partial<FocusedReads> as FocusedReads,
    limits: LIMITS,
  });
  assert.equal(await loadTasks(failing), "failed");
});

test("get_overview returns it with get_task_economics's numbers", async () => {
  const tasks = await loadTasks(at([]));
  const view = WIDGET_DATA.tasks({ tasks } as FocusedOverviewData, true) as {
    windowDays: number;
    totals: Record<string, unknown>;
    change: unknown;
  };
  const health = report(30);
  assert.equal(view.windowDays, 30);
  assert.deepEqual(view.totals, { ...numbersView(health.totals), unknown: health.totals.unknown });
  assert.deepEqual(view.change, health.change);
  assert.equal(WIDGET_DATA.tasks({ tasks: null } as FocusedOverviewData, true), null);
  assert.deepEqual(WIDGET_DATA.tasks({ tasks: "failed" } as FocusedOverviewData, true), {
    failed: true,
  });
});

test("only a layout that holds it reads it", async () => {
  const asked: number[] = [];
  const { reads } = at(asked);
  const base = {
    project: PROJECT,
    organization: ORGANIZATION,
    window: 30 as const,
    now: NOW,
    limits: LIMITS,
  };
  // Every other read fails fast: only the tasks read matters here.
  const quiet = new Proxy(reads, {
    get: (target, name: string) =>
      name in target
        ? target[name as keyof FocusedReads]
        : async () => {
            throw new Error(`not read here: ${name}`);
          },
  });
  const off = await loadFocusedOverview({
    content: "allowed",
    ...base,
    reads: quiet,
    layout: defaultLayout(offeredWidgets(false)),
  });
  assert.equal(off.tasks, null);
  assert.deepEqual(asked, []);
  const on = await loadFocusedOverview({
    content: "allowed",
    ...base,
    reads: quiet,
    layout: defaultLayout(offeredWidgets(false, { tasks: true })),
  });
  assert.notEqual(on.tasks, null);
  assert.deepEqual(asked, [30]);
});
