import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { metricQuery } from "@/lib/contracts/query";
import { seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { SqlScope } from "@/lib/synthesis/metrics/catalog";
import { metricSeams } from "@/lib/synthesis/metrics/query";
import type { RqlContentAccess } from "@/lib/synthesis/rql/compile";
import { sqlQueryRunner } from "@/lib/synthesis/rql/query";
import { createRqlGate } from "@/lib/synthesis/rql/run";
import {
  createProcessRqlClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { resolveTraceRange } from "@/lib/synthesis/traces/view";
import { loadWidget, loadWidgets } from "@/lib/views/dashboards/data";
import {
  changeWidgets,
  createDashboard,
  deleteDashboard,
  getDashboard,
  getDashboards,
} from "@/lib/views/dashboards/store";
import { isWidget } from "@/lib/views/dashboards/stored-widget";
import type { Widget, WidgetResult } from "@/lib/views/dashboards/types";
import { formOf, formWidget, sqlWidgetQuery } from "@/lib/views/dashboards/widget";
import { readDashboardItems } from "@/lib/views/home/dashboard-items";
import { FOCUSED_READS, loadFocusedOverview } from "@/lib/views/home/focused-load";
import type { OverviewReadScope } from "@/lib/views/home/overview-reads";
import {
  findDashboardWidget,
  offeredDashboardWidgets,
} from "@/lib/views/overview-layout/dashboard-widgets";
import {
  changeLayout,
  DEFAULT_LAYOUT,
  dashboardItemId,
  type OverviewLayout,
} from "@/lib/views/overview-layout/domain/layout";

/** A dashboard widget on the Overview shows what its dashboard shows, as it is now. */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-11-24T10:00:00Z");
const EDITOR = { updatedBy: "ana", updatedByName: "Ana" };
const BY_MODEL: Widget = {
  ...formWidget(formOf(metricQuery("trace_count", "count", { dimensions: ["model"] })), "table"),
  id: "models",
  title: "Runs by model",
  layout: { x: 0, y: 0, w: 6, h: 5 },
};

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;
let rql: RqlTestClickHouse;

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema }) as unknown as ReturnType<typeof getDb>;
  // A metric widget is RQL: it reads the test process's ClickHouse through the RQL runner.
  rql = await createProcessRqlClickHouse();
  metricSeams.sql = sqlQueryRunner({
    run: {
      executor: rql.executor,
      gate: createRqlGate(),
      observe: async () => {},
      organizationOf: async () => ORG,
    },
  });
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'Agent', 'agent'), ('${OTHER}', '${ORG}', 'Other', 'other');
  `);
  for (const [n, model, environment, daysAgo] of [
    [1, "gpt-4o", "web", 1],
    [2, "gpt-4o", "web", 2],
    [3, "claude-sonnet-4-6", "web", 3],
    [4, "gpt-4o", "batch", 1],
    [5, "gpt-4o", "web", 20],
  ] as const) {
    const at = new Date(NOW.getTime() - daysAgo * 86_400_000);
    await seedTraceSummaries([
      {
        projectId: PROJECT,
        traceId: String(n).padStart(32, "0"),
        startedAt: at,
        durationMs: 100,
        hasError: false,
        inputTokens: 1,
        outputTokens: 1,
        costUsd: "0",
        models: [model],
        environment,
        spansMaxReceivedAt: at,
        updatedAt: at,
      },
    ]);
  }
});
beforeEach(() => client.exec("delete from dashboards"));
after(async () => {
  await rql.drop();
  await client.close();
});

const board = async (projectId = PROJECT) => {
  const made = await createDashboard(
    {
      projectId,
      name: "Board",
      widgets: [BY_MODEL],
      filters: { environments: ["web"] },
      ...EDITOR,
    },
    db,
  );
  assert.ok(made);
  return made;
};

async function overview(layout: OverviewLayout, window: 7 | 30 = 7) {
  const { dashboards } = await loadFocusedOverview({
    content: "allowed",
    project: { id: PROJECT, name: "Agent", slug: "agent", isDemo: false },
    organization: { id: ORG } as Parameters<typeof loadFocusedOverview>[0]["organization"],
    window,
    now: NOW,
    layout,
    db,
    reads: FOCUSED_READS,
  });
  return dashboards;
}

/** Only the item: the others would read the pool. */
function withItem(id: ReturnType<typeof dashboardItemId>): OverviewLayout {
  const without = DEFAULT_LAYOUT.map((widget) => ({ ...widget, removed: true }));
  return changeLayout(without, {
    kind: "add",
    widget: id,
    source: { title: "Runs by model", w: 6, h: 5 },
  });
}

test("the same rows as on the dashboard, for the same range and filters", async () => {
  const { id } = await board();
  const entry = dashboardItemId(id, "models");
  for (const window of [7, 30] as const) {
    const items = await overview(withItem(entry), window);
    assert.ok(items && items !== "failed");
    const item = items[entry];
    assert.ok(item?.kind === "widget");
    const dashboard = await getDashboard(PROJECT, id, db);
    assert.ok(dashboard);
    const range = resolveTraceRange({ range: `${window}d` }, NOW);
    const [result] = await loadWidgets(
      PROJECT,
      dashboard.widgets,
      { ...range, filter: dashboard.filters, content: "allowed" },
      (project, widget, at) => loadWidget(project, widget, at, db),
    );
    assert.deepEqual(item.result, result);
    assert.ok(result?.kind === "sql");
    assert.deepEqual(
      result.rows.map(([model, traces]) => [model, Number(traces)]),
      [
        ["gpt-4o", window === 7 ? 2 : 3],
        ["claude-sonnet-4-6", 1],
      ],
    );
    assert.deepEqual(item.filters, { environments: ["web"] });
    assert.deepEqual(item.range, { preset: `${window}d`, from: range.from, to: range.to });
    assert.equal(item.dashboard.name, "Board");
    assert.equal(item.dashboard.href, `/project/${PROJECT}/dashboards/${id}`);
  }
});

test("it follows an edit of the source widget", async () => {
  const { id } = await board();
  const entry = dashboardItemId(id, "models");
  await changeWidgets(
    {
      projectId: PROJECT,
      id,
      change: (widgets) =>
        widgets.filter(isWidget).map((widget) => ({
          ...widget,
          ...formWidget(formOf(metricQuery("trace_count", "count")), "number"),
          title: "Runs",
        })),
      ...EDITOR,
    },
    db,
  );
  const items = await overview(withItem(entry));
  const item = items && items !== "failed" && items[entry];
  assert.ok(item && item.kind === "widget");
  assert.equal(item.title, "Runs");
  assert.equal(item.widget.chart, "number");
  assert.ok(item.result?.kind === "sql");
  assert.deepEqual(
    item.result.rows.map(([traces]) => Number(traces)),
    [3],
  );
});

test("a source that is gone, another project's, or a reference that cannot be read is broken", async () => {
  const { id } = await board();
  const other = await board(OTHER);
  const problemOf = async (entry: ReturnType<typeof dashboardItemId>) => {
    const items = await overview(withItem(entry));
    const item = items && items !== "failed" && items[entry];
    assert.ok(item && item.kind === "broken");
    return item.problem;
  };
  const gone = "It was removed from the dashboard Board.";
  assert.equal(await problemOf(dashboardItemId(id, "no-such")), gone);
  assert.equal(await problemOf(dashboardItemId(other.id, "models")), "Its dashboard was deleted.");
  assert.match(await problemOf("dashboard:not-a-reference"), /cannot be read/);
  await client.query("update dashboards set widgets = $1 where id = $2", [
    JSON.stringify([{ ...BY_MODEL, query: { kind: "nothing" } }]),
    id,
  ]);
  assert.ok(await problemOf(dashboardItemId(id, "models")));
  await deleteDashboard(PROJECT, id, db);
  assert.equal(await problemOf(dashboardItemId(id, "models")), "Its dashboard was deleted.");
});

test("nothing is read without an entry, and a failed read is not an empty one", async () => {
  assert.equal(
    await overview(DEFAULT_LAYOUT.map((widget) => ({ ...widget, removed: true }))),
    null,
  );
  const failed = await loadFocusedOverview({
    content: "allowed",
    project: { id: PROJECT, name: "Agent", slug: "agent", isDemo: false },
    organization: { id: ORG } as Parameters<typeof loadFocusedOverview>[0]["organization"],
    window: 7,
    now: NOW,
    layout: withItem(dashboardItemId(OTHER, "models")),
    db,
    reads: {
      ...FOCUSED_READS,
      dashboards: async () => {
        throw new Error("statement timeout");
      },
    },
  });
  assert.equal(failed.dashboards, "failed");
});

test("an RQL widget shows its rows", async () => {
  const made = await createDashboard(
    {
      projectId: PROJECT,
      name: "RQL",
      widgets: [
        {
          id: "rql",
          title: "Traces",
          query: sqlWidgetQuery("select count(*) as traces from traces"),
          chart: "table",
          layout: { x: 0, y: 0, w: 6, h: 5 },
        },
      ],
      filters: {},
      ...EDITOR,
    },
    db,
  );
  assert.ok(made);
  const rows: WidgetResult = {
    kind: "sql",
    columns: [{ name: "traces", type: "integer" }],
    rows: [[4]],
    truncated: false,
  };
  const at = {
    projectId: PROJECT,
    organization: { id: ORG } as OverviewReadScope["organization"],
    current: { since: new Date(NOW.getTime() - 7 * 86_400_000), until: NOW },
    before: { since: new Date(NOW.getTime() - 14 * 86_400_000), until: NOW },
    now: NOW,
    db,
  };
  const id = dashboardItemId(made.id, "rql");
  const asked: SqlScope[] = [];
  const read = (content: RqlContentAccess = "allowed") =>
    readDashboardItems(
      { ...at, content },
      [id],
      { preset: "7d", from: "", to: "" },
      {
        dashboards: getDashboards,
        widget: async (_project, _widget, scope) => {
          asked.push(scope);
          return rows;
        },
      },
    );
  const item = (await read())[id];
  assert.equal(item?.kind === "widget" && item.result, rows);
  // The read of a widget has the content access of the reader of the Overview.
  await read("withheld");
  assert.deepEqual(
    asked.map(({ content }) => content),
    ["allowed", "withheld"],
  );
});

test("the picker offers the project's own widgets, by dashboard", async () => {
  const { id } = await board();
  await board(OTHER);
  const source = { title: "Runs by model", w: 6, h: 5 };
  assert.deepEqual(await offeredDashboardWidgets(PROJECT, db), [
    { id, name: "Board", widgets: [{ id: "models", ...source }] },
  ]);
  const ref = { dashboardId: id, widgetId: "models" };
  assert.deepEqual(await findDashboardWidget(PROJECT, ref, db), source);
  assert.equal(await findDashboardWidget(OTHER, ref, db), null);
});
