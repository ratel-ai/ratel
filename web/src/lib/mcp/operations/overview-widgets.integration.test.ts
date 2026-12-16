import assert from "node:assert/strict";
import { after, test } from "node:test";
import { z } from "zod";
import { metricQuery } from "@/lib/contracts/query";
import {
  defaultOverviewDeps,
  type OverviewOperationDeps,
  overviewOperations,
  WIDGET_DATA,
} from "@/lib/mcp/operations/overview";
import { PROJECT_ID } from "@/lib/readings/trace-signals/signals/integration-support";
import { metricSeams } from "@/lib/synthesis/metrics/query";
import { sqlQueryRunner } from "@/lib/synthesis/rql/query";
import { createRqlGate } from "@/lib/synthesis/rql/run";
import {
  createProcessRqlClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { createDashboard, deleteDashboard } from "@/lib/views/dashboards/store";
import { formOf, formWidget } from "@/lib/views/dashboards/widget";
import { changeOverviewLayout, readOverviewLayout } from "@/lib/views/overview-layout/actions";
import {
  dashboardItemId,
  MAX_DASHBOARD_ITEMS,
  type OverviewWidgetId,
  WIDGET_CATALOG,
} from "@/lib/views/overview-layout/domain/layout";

import { ANA, dataOf, empty, KEY, OVERVIEW_WIDGETS, refusal, setup } from "./overview.test-support";

/** The Overview over MCP: one widget alone, and the widgets of a dashboard. */

test("the view gets the page's own data, and only a view does", async () => {
  const { call } = await setup();
  const plain = await call("get_overview");
  assert.ok(plain.ok && plain.view === undefined);
  const viewed = await call("get_overview", {}, ANA, true);
  assert.ok(viewed.ok);
  assert.equal(viewed.view?.kind, "overview");
  assert.ok(viewed.view);
  assert.equal((viewed.view.overview as { project: { id: string } }).project.id, PROJECT_ID);
});

test("one widget: only its data, with the page's numbers, for both ranges", async () => {
  const { call } = await setup();
  for (const range of ["7d", "30d"]) {
    const page = dataOf(await call("get_overview", { range }));
    for (const widget of OVERVIEW_WIDGETS) {
      const one = dataOf(await call("get_overview", { widget, range }));
      assert.deepEqual(one[widget], page[widget], `${widget} ${range}`);
      assert.ok(one[widget], widget);
      assert.equal(one.widget, widget);
      assert.equal(one.range, range);
      for (const other of OVERVIEW_WIDGETS)
        if (other !== widget) assert.ok(!(other in one), `${other} in ${widget}`);
      assert.ok(!("layout" in one));
    }
  }
});

test("one widget: the loader is asked for it alone, and its view draws it alone", async () => {
  const asked: string[][] = [];
  const { call } = await setup({
    loadOverview: async (input) => {
      asked.push((input.layout ?? []).map(({ id }) => id));
      return empty(input);
    },
  });
  for (const widget of OVERVIEW_WIDGETS) {
    const viewed = await call("get_overview", { widget }, ANA, true);
    assert.ok(viewed.ok);
    assert.equal(viewed.view?.widget, widget);
  }
  assert.deepEqual(
    asked,
    OVERVIEW_WIDGETS.map((id) => [id]),
  );
  const page = await call("get_overview", {}, ANA, true);
  assert.ok(page.ok && page.view && !("widget" in page.view));
});

test("one widget: a removed one can be asked for alone, also with an API key", async () => {
  const { call } = await setup();
  await call("change_overview_layout", { change: "remove", widget: "topology" });
  const whole = await call("get_overview");
  assert.equal(dataOf(whole).topology, null);
  assert.ok(whole.ok);
  assert.match(whole.hint ?? "", /Call get_overview with widget/);
  for (const auth of [ANA, KEY])
    assert.ok(dataOf(await call("get_overview", { widget: "topology" }, auth)).topology.nodes);
});

test("an unknown widget is refused with the names of the widgets", async () => {
  const { call } = await setup();
  const result = await call("get_overview", { widget: "spend" });
  assert.equal(refusal(result)?.[0], "invalid_params");
  assert.match(
    result.ok ? "" : result.message,
    /"spend"\. The widgets are: metrics, topology, health, attention, alerts\./,
  );
});

test("a later widget has its single-widget read and its place, and no new operation", async () => {
  const spend = "spend" as OverviewWidgetId;
  const more = [
    ...WIDGET_CATALOG,
    { id: spend, min: { w: 3, h: 3 }, place: { x: 0, y: 16, w: 6, h: 4 } },
  ];
  const over: Partial<OverviewOperationDeps> = {
    widgets: more,
    widgetData: { ...WIDGET_DATA, [spend]: (data: object) => (data as Spend).spend },
    loadOverview: async (input) =>
      ({
        ...empty(input),
        spend: { usd: 2 },
      }) as never,
  };
  type Spend = { spend?: { usd: number } };
  const { call } = await setup({ ...over, offeredWidgets: async () => more });
  const one = await call("get_overview", { widget: "spend" }, ANA, true);
  assert.deepEqual(dataOf(one).spend, { usd: 2 });
  assert.equal(one.ok && one.view?.widget, "spend");
  assert.deepEqual(dataOf(await call("get_overview")).spend, { usd: 2 });
  const listed = overviewOperations({ ...defaultOverviewDeps, ...over });
  assert.deepEqual(
    listed.map(({ id }) => id),
    overviewOperations().map(({ id }) => id),
  );
  assert.match(JSON.stringify(z.toJSONSchema(listed[0].params)), /"alerts","spend"\]/);

  // Behind a flag that is off for this project, it is no widget.
  const off = await setup({ ...over, offeredWidgets: async () => WIDGET_CATALOG });
  assert.equal(refusal(await off.call("get_overview", { widget: "spend" }))?.[0], "invalid_params");
});

test("a change of the layout draws the Overview that it made, and only for a view", async () => {
  const { call } = await setup();
  const change = { change: "remove", widget: "topology" };
  const plain = await call("change_overview_layout", change);
  assert.ok(plain.ok && plain.view === undefined);
  const viewed = await call(
    "change_overview_layout",
    { change: "add", widget: "topology" },
    ANA,
    true,
  );
  const page = await call("get_overview", {}, ANA, true);
  assert.ok(viewed.ok && page.ok);
  assert.equal(viewed.view?.kind, "overview");
  assert.deepEqual(viewed.view, page.view);
});

test("a drawing that fails does not make a saved change look refused", async () => {
  const { call } = await setup({
    loadOverview: async () => {
      throw new Error("statement timeout");
    },
  });
  const result = await call(
    "change_overview_layout",
    { change: "remove", widget: "topology" },
    ANA,
    true,
  );
  assert.ok(result.ok && result.view === undefined);
  assert.ok(
    dataOf(result).layout.widgets.some(
      (w: { id: string; removed: boolean }) => w.id === "topology" && w.removed,
    ),
  );
});

const BOARD_WIDGET = {
  ...formWidget(formOf(metricQuery("trace_count", "count")), "number"),
  id: "runs",
  title: "Runs",
  layout: { x: 0, y: 0, w: 6, h: 4 },
};

/** RQL over this test process's ClickHouse, made once for the board tests. */
let rql: Promise<RqlTestClickHouse> | undefined;
after(async () => {
  if (rql) await (await rql).drop();
});

async function withBoard(over: Partial<OverviewOperationDeps> = {}) {
  const at = await setup(over);
  rql ??= createProcessRqlClickHouse();
  // A metric widget is RQL: it reads through the RQL runner, on this process's ClickHouse.
  metricSeams.sql = sqlQueryRunner({
    run: {
      executor: (await rql).executor,
      gate: createRqlGate(),
      observe: async () => {},
    },
  });
  const made = await createDashboard(
    {
      projectId: PROJECT_ID,
      name: "Board",
      widgets: [BOARD_WIDGET],
      updatedBy: "ana",
      updatedByName: "Ana",
    },
    at.db as never,
  );
  assert.ok(made);
  const { id } = made;
  const ref = { dashboardId: id, widgetId: "runs" };
  return { ...at, id, ref, entry: dashboardItemId(id, "runs") };
}

test("a dashboard widget: added, moved and removed as on the web, with the client in the history", async () => {
  const { call, web, ref, entry } = await withBoard();
  const added = dataOf(await call("change_overview_layout", { change: "add", ...ref }));
  assert.equal(added.changed, "Added Runs");
  const placed = added.layout.widgets.find(({ id }: { id: string }) => id === entry);
  assert.deepEqual(placed, {
    id: entry,
    ...ref,
    name: "Runs",
    removed: false,
    x: 0,
    y: 20,
    w: 6,
    h: 4,
  });
  const onWeb = await readOverviewLayout(PROJECT_ID, web);
  assert.ok(onWeb.ok && onWeb.layout.some(({ id }) => id === entry));
  dataOf(await call("change_overview_layout", { change: "move", ...ref, x: 0, y: 0 }));
  dataOf(await call("change_overview_layout", { change: "resize", ...ref, w: 4, h: 3 }));
  dataOf(await call("change_overview_layout", { change: "remove", ...ref }));
  const { changes } = dataOf(await call("list_overview_changes"));
  assert.deepEqual(
    changes.map(({ what, source, client }: Record<string, string>) => [what, source, client]),
    ["Removed Runs", "Resized Runs", "Moved Runs", "Added Runs"].map((what) => [
      what,
      "mcp",
      "claude-code",
    ]),
  );
  // The web's own add is the same entry, and an agent reads it.
  assert.ok((await changeOverviewLayout(PROJECT_ID, { kind: "add", widget: entry }, web, null)).ok);
  assert.ok(dataOf(await call("get_overview")).dashboardWidgets.length === 1);
});

test("a dashboard widget: the page and the widget alone have its numbers, and the view its drawing", async () => {
  const { call, ref, entry, id } = await withBoard();
  await call("change_overview_layout", { change: "add", ...ref });
  for (const range of ["7d", "30d"]) {
    const viewed = await call("get_overview", { range }, ANA, true);
    const [widget] = dataOf(viewed).dashboardWidgets;
    assert.equal(widget.name, "Runs");
    assert.equal(widget.dashboard, "Board");
    assert.equal(widget.href, `/project/${PROJECT_ID}/dashboards/${id}`);
    assert.equal(widget.result.kind, "sql");
    assert.equal(typeof widget.summary, "string");
    assert.ok(viewed.ok && viewed.view);
    const { dashboards } = viewed.view.overview as {
      dashboards: Record<string, { kind: string }>;
    };
    assert.equal(dashboards[entry].kind, "widget");
    const one = await call("get_overview", { ...ref, range }, ANA, true);
    assert.deepEqual(dataOf(one).dashboardWidgets, [widget]);
    assert.ok(!("metrics" in dataOf(one)) && !("layout" in dataOf(one)));
    assert.equal(one.ok && one.view?.widget, entry);
  }
  // Alone it needs no place on the Overview, also for an API key.
  await call("change_overview_layout", { change: "remove", ...ref });
  assert.equal(dataOf(await call("get_overview", ref, KEY)).dashboardWidgets.length, 1);
  assert.deepEqual(dataOf(await call("get_overview")).dashboardWidgets, []);
});

test("a dashboard widget: a deleted source says why, and can be removed", async () => {
  const { call, ref, id, db } = await withBoard();
  await call("change_overview_layout", { change: "add", ...ref });
  await deleteDashboard(PROJECT_ID, id, db as never);
  const [widget] = dataOf(await call("get_overview")).dashboardWidgets;
  assert.equal(widget.name, "Runs");
  assert.equal(widget.problem, "Its dashboard was deleted.");
  assert.equal(
    dataOf(await call("change_overview_layout", { change: "remove", ...ref })).changed,
    "Removed Runs",
  );
});

test("a dashboard widget: the same refusals as the web", async () => {
  const on = await withBoard();
  const { ref } = on;
  const add = { change: "add", ...ref };
  const at = async (call: typeof on.call, params: object, auth = ANA) =>
    refusal(await call("change_overview_layout", params as Record<string, unknown>, auth));
  assert.deepEqual(await at(on.call, add, KEY), ["forbidden", "api_key"]);
  const stranger = { ...(ANA as { kind: "oauth" }), memberships: [] } as never;
  assert.equal((await at(on.call, add, stranger))?.[0], "not_found");
  assert.equal((await at(on.call, { ...add, widgetId: "gone" }))?.[0], "invalid_params");
  const wrong: object[] = [
    { change: "add", dashboardId: ref.dashboardId },
    { ...add, widget: "health" },
    { ...add, dashboardId: "not-an-id" },
  ];
  for (const params of wrong)
    assert.equal((await at(on.call, params))?.[0], "invalid_params", JSON.stringify(params));
  for (let index = 0; index < MAX_DASHBOARD_ITEMS; index += 1) {
    const made = await createDashboard(
      {
        projectId: PROJECT_ID,
        name: `B${index}`,
        widgets: [BOARD_WIDGET],
        updatedBy: "ana",
        updatedByName: "Ana",
      },
      on.db as never,
    );
    assert.ok(made);
    const { id } = made;
    assert.equal(await at(on.call, { ...add, dashboardId: id }), null);
  }
  assert.deepEqual(await at(on.call, add), ["conflict", "too_many"]);

  const support = await withBoard({ restricted: async () => true });
  assert.deepEqual(await at(support.call, { change: "add", ...support.ref }), [
    "forbidden",
    "support_session",
  ]);
});
