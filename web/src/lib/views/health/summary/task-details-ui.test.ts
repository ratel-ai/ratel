// First: lets node load the components' stylesheet imports, and gives the router contexts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { nextSortDirection } from "@ratel/design-system/table-model";
import {
  AppRouterContext,
  type AppRouterInstance,
} from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { createElement, type ReactElement, type ReactNode } from "react";
import { prerender } from "react-dom/static.edge";
import {
  basisLine,
  panelStats,
  TaskDetails,
} from "@/components/console/health/focused/TaskDetails";
import { INTENT_BOX, IntentTable } from "@/components/console/health/focused/TaskEconomics";
import { TASK_DETAILS_TITLE } from "@/components/console/health/v2/SummaryView";
import { TaskStrip } from "@/components/console/health/v2/TaskStrip";
import { RootCausesPanelOf } from "@/components/console/sentiment/RootCauses";
import { taskCompletionCard } from "@/lib/views/health/root-causes/completion-card";
import { taskEconomicsReport } from "@/lib/views/health/task-economics/model";
import {
  economicsIntentRows,
  type IntentSortColumn,
  sortIntentRows,
} from "@/lib/views/health/task-economics/view";
import { render, visibleText } from "@/lib/views/tasks/test-support";
import { unavailableSentimentPage } from "@/lib/views/traces/sentiment/page-model";
import { NO_SENTIMENT_FILTERS } from "@/lib/views/traces/sentiment/page-paths";

/** Agent health's Task details panel: what the page keeps, and what the panel shows in which order. */

const PROJECT = "6b64f504-f84f-447a-afe4-fb84054735fb";
const CARD = taskCompletionCard(PROJECT, 7, [
  { result: "completed", tasks: 287 },
  { result: "completed_after_friction", tasks: 20 },
  { result: "not_completed", tasks: 22 },
]);

const task = (taskId: string, result: string, costUsd: number | null = null) => ({
  taskId,
  result,
  priced: costUsd !== null,
  costUsd,
});

const REPORT = taskEconomicsReport({
  windowDays: 3,
  from: new Date("2026-12-10T00:00:00Z"),
  to: new Date("2026-12-13T00:00:00Z"),
  groups: [
    { day: "2026-12-10", result: "completed", tasks: 4, pricedTasks: 4, costUsd: 2 },
    { day: "2026-12-12", result: "not_completed", tasks: 1, pricedTasks: 1, costUsd: 1 },
  ],
  previousGroups: [],
  intentTasks: [
    task("a", "completed", 1),
    task("b", "not_completed", 1),
    task("c", "completed", 3),
    task("d", "completed", 1),
    task("e", "completed", 1),
  ],
  intentOf: new Map([
    ["a", { id: "i-refund", label: "Refund" }],
    ["b", { id: "i-refund", label: "Refund" }],
    ["c", { id: "i-ship", label: "Shipping" }],
  ]),
  capped: false,
  minTasks: 1,
  toolCalls: new Map([["completed", 10]]),
});

const ROUTER = {
  back() {},
  forward() {},
  prefetch() {},
  push() {},
  replace() {},
  refresh() {},
  hmrRefresh() {},
} as unknown as AppRouterInstance;

/** Streams to the end, so the async parts inside Suspense are drawn too. */
async function stream(node: ReactNode): Promise<string> {
  const tree = createElement(
    AppRouterContext.Provider,
    { value: ROUTER },
    createElement(
      PathnameContext.Provider,
      { value: `/project/${PROJECT}/health` },
      createElement(SearchParamsContext.Provider, { value: new URLSearchParams("rc=1") }, node),
    ),
  );
  // A prerender waits for every Suspense boundary, so the HTML is in the order the page shows.
  const { prelude } = await prerender(tree);
  return inlineSegments(await new Response(prelude).text());
}

/**
 * A boundary that resolved after the shell comes as a hidden segment at the end, with a template
 * where it goes: put each one in its place, as the browser does, so the HTML reads in page order.
 */
function inlineSegments(html: string): string {
  let out = html;
  for (;;) {
    const start = out.search(/<div hidden id="S:\d+">/);
    if (start < 0) return out;
    const id = out.slice(start).match(/id="S:(\d+)"/)?.[1];
    // The segment ends where its div closes: count the divs inside it.
    let depth = 0;
    let at = start;
    let end = -1;
    for (const tag of out.slice(start).matchAll(/<div\b|<\/div>/g)) {
      at = start + (tag.index ?? 0);
      depth += tag[0] === "</div>" ? -1 : 1;
      if (depth === 0) {
        end = at + "</div>".length;
        break;
      }
    }
    assert.ok(end > start, "the segment closes");
    const inner = out.slice(out.indexOf(">", start) + 1, end - "</div>".length);
    out = (out.slice(0, start) + out.slice(end)).replace(
      new RegExp(`<template id="B:${id}"></template>`),
      inner,
    );
  }
}

/** The Task details panel and its body, as Agent health builds them. */
function panel() {
  const host = RootCausesPanelOf({
    windowDays: 7,
    model: unavailableSentimentPage(PROJECT, 7, {
      filters: NO_SENTIMENT_FILTERS,
      sort: "impact",
      open: null,
    }),
    host: { path: `/project/${PROJECT}/health`, query: "days=7" },
    otherParam: "peek",
    now: "2026-12-13T00:00:00Z",
    turn: null,
    details: {
      title: TASK_DETAILS_TITLE,
      subtitle: "Results, cost and root causes of tasks this week",
      lead: createElement(TaskDetails, {
        projectId: PROJECT,
        card: CARD,
        economics: Promise.resolve(REPORT),
      }),
    },
  }) as ReactElement<{
    title?: string;
    closeOnOutsideClick?: boolean;
    content: ReactNode;
  }>;
  return host.props;
}

test("the page's task card keeps the tasks line, the status rows and See more details, no numbers", () => {
  const html = render(
    createElement(TaskStrip, { card: CARD, hallucinations: null, windowDays: 7 }),
  );
  const text = visibleText(html);
  assert.match(
    text,
    /329 tasks this week\s*See more details[^]*Completed\s*87%\s*287[^]*Not completed\s*7%\s*22/,
  );
  assert.doesNotMatch(text, /See root causes|Success rate|Cost per successful task/);
  assert.doesNotMatch(html, /data-health-task-economics|data-economics-stat/);
  assert.doesNotMatch(html, /Avg tool calls|Avg cost|data-task-status-average/);
  // The link opens the panel by its address, so a reload opens it again.
  assert.match(html, /<a[^>]*data-task-completion-open=""[^>]*href="[^"]*rc=1[^"]*"/);
});

test("Task details shows the numbers, the days, the intents, the status rows, then Root cause analysis", async () => {
  const { title, content } = panel();
  assert.equal(title, "Details of tasks");
  const html = await stream(content);
  const parts = [...html.matchAll(/data-task-details-part="([\w-]+)"/g)].map((match) => match[1]);
  assert.deepEqual(parts, ["numbers", "economics", "statuses", "root-causes"]);
  // No subtexts in the panel: no hints, no "Days are UTC.", no line under Root cause analysis.
  assert.doesNotMatch(html, /Days are UTC|Why tasks were not completed/);
  const economics = html.slice(html.indexOf('data-task-details-part="economics"'));
  assert.ok(
    economics.indexOf('data-economics-chart="share"') < economics.indexOf("data-economics-intents"),
    "the daily charts come before the intents",
  );
  assert.match(html, /Day by day, last 3 days/);
  // Success rate first, then total tasks and tasks a day, then cost per successful task.
  const stats = [...html.matchAll(/data-economics-stat="(\w+)"/g)].map((match) => match[1]);
  assert.deepEqual(stats, ["successRate", "total", "daily", "costPerSuccess"]);
  assert.match(html, /Couldn(?:&#x27;|')t load root cause analysis/);
});

test("the panel's status rows add average tool calls and cost, with a dash where nothing is known", async () => {
  const html = await stream(panel().content);
  const rows = html.slice(html.indexOf('data-task-details-part="statuses"'));
  const row = (status: string) => {
    const from = rows.indexOf(`data-task-status="${status}"`);
    return visibleText(rows.slice(from, rows.indexOf("</li>", from))).replace(/\s+/g, " ");
  };
  // 10 calls and $2 over 4 completed tasks; no task after friction; one failed at $1, with no call.
  assert.match(row("completed"), /287 Avg tool calls 2\.5 ?Avg cost \$0\.50/);
  assert.match(row("completed_after_friction"), /20 Avg tool calls – ?Avg cost –/);
  assert.match(row("not_completed"), /22 Avg tool calls 0\.0 ?Avg cost \$1\.00/);
});

test("Task details closes on a click outside it; Root cause analysis alone keeps the old behavior", () => {
  assert.equal(panel().closeOnOutsideClick, true);
  const alone = RootCausesPanelOf({
    windowDays: 7,
    model: null,
    host: { path: `/project/${PROJECT}/traces/sentiment`, query: "" },
    otherParam: "peek",
    now: "2026-12-13T00:00:00Z",
    turn: null,
  }) as ReactElement<{ title?: string; closeOnOutsideClick?: boolean }>;
  assert.equal(alone.props.closeOnOutsideClick, undefined);
  assert.equal(alone.props.title, undefined, "named Root cause analysis by default");
});

test("the panel's numbers are success rate, total tasks, tasks a day, then cost per successful task", () => {
  assert.deepEqual(
    panelStats(REPORT).map((stat) => [stat.label, stat.value]),
    [
      ["Success rate", "80%"],
      ["Total tasks", "5"],
      // 5 tasks over 3 days.
      ["Avg daily tasks", "1.7"],
      ["Cost per successful task", "$0.75"],
    ],
  );
});

test("the intent table scrolls in its own short box, under a header that stays, and each column sorts", () => {
  const rows = economicsIntentRows(PROJECT, REPORT, 7);
  const html = render(createElement(IntentTable, { rows }));
  assert.match(INTENT_BOX, /max-h-44/);
  assert.match(INTENT_BOX, /overflow-y-auto/);
  assert.match(html, new RegExp(`class="${INTENT_BOX}" data-economics-intents=""`));
  assert.match(html, /<th[^>]*class="sticky top-0/);
  for (const header of ["Intent", "Tasks", "Success rate", "Cost per successful task"])
    assert.match(html, new RegExp(`<th[^>]*><a [^>]*>${header}`), `${header} sorts`);
});

test("a second click on a column header turns its order around, for every column", () => {
  const columns: Array<[IntentSortColumn, "asc" | "desc"]> = [
    ["label", "asc"],
    ["traffic", "desc"],
    ["successRate", "desc"],
    ["costPerSuccess", "desc"],
  ];
  const rows = economicsIntentRows(PROJECT, REPORT, 7);
  for (const [id, first] of columns) {
    const once = nextSortDirection(id, undefined, first);
    const twice = nextSortDirection(id, { id, direction: once }, first);
    assert.equal(once, first);
    assert.notEqual(twice, once, `${id} sorts both ways`);
    const order = (direction: "asc" | "desc") =>
      sortIntentRows(rows, { id, direction }).map((row) => row.key);
    assert.notDeepEqual(order("asc"), order("desc"), `${id}: the two orders differ`);
  }
});

test("under the numbers: how many sessions they cover, and that no model checked the answers", () => {
  const sessions = { seen: 68, withResult: 48 };
  assert.equal(
    basisLine({ sessions, modelChecked: 0 }),
    "Results for 48 of 68 sessions · Answers not checked by a model",
  );
  assert.equal(basisLine({ sessions, modelChecked: 12 }), "Results for 48 of 68 sessions");
  assert.equal(basisLine({ sessions: null, modelChecked: null }), null);
});
