// First: lets node load the components' stylesheet imports, and gives the router contexts.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createElement } from "react";
import { DashboardView } from "@/components/console/dashboards/DashboardView";
import { metricQuery } from "@/lib/contracts/query";
import { loadEachWidget } from "@/lib/views/dashboards/data";
import { dashboardTimeWindow } from "@/lib/views/dashboards/time-window";
import type { DashboardWidget, WidgetResult } from "@/lib/views/dashboards/types";
import { formOf, formWidget } from "@/lib/views/dashboards/widget";
import { PROJECT_ID, render, visibleText } from "@/lib/views/tasks/test-support";

/** The default 7 days, as the page resolves it. */
const TIME = dashboardTimeWindow({ range: "7d" }, null, new Date("2026-11-24T12:00:00.000Z"));

/** A dashboard streams: its frame and widget slots first, then each widget as its read ends. */

const AT = "2026-11-24T12:00:00.000Z";
const SCOPE = {
  content: "allowed" as const,
  since: new Date("2026-11-17T12:00:00.000Z"),
  until: new Date(AT),
};
const widget = (id: string, title: string, x: number): DashboardWidget => ({
  id,
  ...formWidget(formOf(metricQuery("cost", "sum")), "number"),
  title,
  layout: { x, y: 0, w: 4, h: 3 },
});
const WIDGETS: DashboardWidget[] = [
  widget("fast", "Fast", 0),
  widget("slow", "Slow", 4),
  {
    id: "old",
    title: "Old",
    layout: { x: 8, y: 0, w: 4, h: 3 },
    problem: "The widget settings are invalid.",
    stored: {},
  },
];
const RESULT = { kind: "metric" } as unknown as WidgetResult;

test("each widget's numbers settle when its own read ends, not when the slowest does", async () => {
  let finishSlow: (result: WidgetResult) => void = () => {};
  const slow = new Promise<WidgetResult>((resolve) => {
    finishSlow = resolve;
  });
  const each = loadEachWidget(PROJECT_ID, WIDGETS, SCOPE, async (_, read) =>
    read.title === "Slow" ? slow : RESULT,
  );
  assert.equal(each.length, 3);
  const settled: string[] = [];
  each.forEach((promise, index) => {
    void promise.then(() => settled.push(WIDGETS[index].id));
  });
  assert.equal(await each[0], RESULT);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(settled, ["fast"], "the slow widget holds neither the fast one nor itself");
  finishSlow(RESULT);
  assert.deepEqual(
    await Promise.all(each),
    [RESULT, RESULT, null],
    "a broken widget reads nothing",
  );
  assert.deepEqual(settled, ["fast", "slow", "old"]);
});

test("a read that throws fails the widgets still waiting, as the page's one read did", async () => {
  const each = loadEachWidget(PROJECT_ID, WIDGETS.slice(0, 2), SCOPE, async (_, read) => {
    if (read.title === "Slow") throw new Error("pool closed");
    return RESULT;
  });
  assert.equal(await each[0], RESULT);
  await assert.rejects(each[1], /pool closed/);
});

test("the frame and every widget slot draw before any widget's numbers or the filter values land", () => {
  const pending = new Promise<never>(() => {});
  const html = render(
    createElement(DashboardView, {
      projectId: PROJECT_ID,
      dashboard: { id: "d1", name: "Board", defaults: { filters: {}, range: null } },
      filters: {},
      problem: null,
      widgets: WIDGETS.map((widget) => ({ widget, result: pending })),
      facets: pending,
      timeWindow: TIME.picker,
      range: TIME.range,
      draft: null,
    }),
    { pathname: `/project/${PROJECT_ID}/dashboards/d1` },
  );
  const text = visibleText(html);
  assert.match(html, /<h1\b[^>]*>[\s\S]*Board[\s\S]*<\/h1>/);
  assert.deepEqual(
    [...html.matchAll(/data-card="(\w+)"/g)].map(([, id]) => id),
    ["fast", "slow", "old"],
  );
  assert.match(text, /Loading Fast/);
  assert.match(text, /Loading Slow/);
  assert.match(text, /This widget is broken/, "a broken widget waits for nothing");
  assert.equal((html.match(/data-widget-skeleton=""/g) ?? []).length, 2);
});

test("an open widget waits for its own numbers only", () => {
  const html = render(
    createElement(DashboardView, {
      projectId: PROJECT_ID,
      dashboard: { id: "d1", name: "Board", defaults: { filters: {}, range: null } },
      filters: {},
      problem: null,
      widgets: WIDGETS.map((widget) => ({ widget, result: new Promise<never>(() => {}) })),
      facets: { model: [], tool: [], service: [], environment: [] },
      timeWindow: TIME.picker,
      range: TIME.range,
      draft: null,
    }),
    { pathname: `/project/${PROJECT_ID}/dashboards/d1`, search: "?widget=slow" },
  );
  assert.match(visibleText(html), /Loading Slow/);
  assert.doesNotMatch(html, /data-grid-card=/, "no grid");
});

test("the dashboard page awaits no widget and no form data before its frame", () => {
  const page = readFileSync(
    join(
      import.meta.dirname,
      "../../../app/(console)/project/[projectId]/dashboards/[dashboardId]/page.tsx",
    ),
    "utf8",
  );
  const awaits = [...page.matchAll(/\bawait\b([^;]*)/g)].map(([, rest]) => rest.trim());
  assert.ok(
    awaits.every((line) => !/loadEachWidget|loadWidgets|loadWidgetForm|results|facets/.test(line)),
    awaits.join("\n"),
  );
  assert.match(page, /widgets=\{dashboard\.widgets\.map\([\s\S]*?result: results\[index\]/);
  assert.match(page, /facets=\{form\.then\(/);
});

test("the client providers of the form data import no server module (the picker's read)", () => {
  const providers = readFileSync(
    join(import.meta.dirname, "../../../components/console/dashboards/DashboardFormProviders.tsx"),
    "utf8",
  );
  assert.match(providers, /^"use client";/);
  assert.doesNotMatch(providers, /^import \{[^}]*\} from "@\/lib\/views\/scorers\/picker";/m);
});
