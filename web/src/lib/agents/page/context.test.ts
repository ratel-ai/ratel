import assert from "node:assert/strict";
import { test } from "node:test";
import {
  dashboardPageView,
  explorePageView,
  type PageContext,
  pageContextText,
  pageIdentity,
  parsePageContext,
} from "./context";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const DASHBOARD = "44444444-4444-4444-8444-444444444444";

test("Explore gives its time range, its filters, its panels and the selected one", () => {
  const view = explorePageView({
    range: { preset: "7d", from: "2026-11-24", to: "2026-12-01" },
    filters: { environments: ["production"], properties: { tenant: ["acme", "globex"] } },
    panels: [
      {
        title: "",
        query: { kind: "sql", text: "select count() from traces where status = 'error'" },
      },
      { title: "Checkout funnel", query: { kind: "funnel" } },
    ],
    selectedPanel: 1,
  });
  assert.deepEqual(view, {
    timeRange: { preset: "7d", from: "2026-11-24", to: "2026-12-01" },
    filters: [
      { field: "environment", values: ["production"] },
      { field: "prop.tenant", values: ["acme", "globex"] },
    ],
    items: [
      {
        kind: "panel",
        id: "1",
        title: "sql",
        query: "select count() from traces where status = 'error'",
      },
      { kind: "panel", id: "2", title: "Checkout funnel", query: "funnel" },
    ],
    selection: { kind: "panel", id: "2", title: "Checkout funnel" },
  });
});

test("a dashboard gives its name, its widgets, its filters and the selected widget", () => {
  const view = dashboardPageView({
    dashboard: { id: DASHBOARD, name: "Checkout health" },
    range: { preset: "24h" },
    filters: { services: ["checkout"] },
    widgets: [
      { id: "w1", title: "Errors", query: { kind: "sql", text: "select 1" } },
      { id: "w2", title: "Latency", query: { kind: "sql", text: "select 2" } },
    ],
    selectedWidgetId: "w2",
  });
  assert.deepEqual(view.subject, { kind: "dashboard", id: DASHBOARD, name: "Checkout health" });
  assert.deepEqual(view.timeRange, { preset: "24h" });
  assert.deepEqual(view.filters, [{ field: "service", values: ["checkout"] }]);
  assert.deepEqual(
    view.items?.map((item) => [item.id, item.title]),
    [
      ["w1", "Errors"],
      ["w2", "Latency"],
    ],
  );
  assert.deepEqual(view.selection, { kind: "widget", id: "w2", title: "Latency" });
});

test("a long RQL text is clipped, and no filter means an empty list", () => {
  const view = explorePageView({
    range: { preset: "1h" },
    filters: {},
    panels: [{ title: "Big", query: { kind: "sql", text: "x".repeat(5_000) } }],
  });
  assert.equal(view.items?.[0]?.query?.length, 1_000);
  assert.deepEqual(view.filters, []);
  assert.equal(view.selection, undefined);
});

test("every page of the project has an identity; a path outside it has none", () => {
  assert.deepEqual(pageIdentity(`/project/${PROJECT}`, PROJECT), {
    id: "overview",
    title: "Overview",
    path: `/project/${PROJECT}`,
  });
  assert.deepEqual(pageIdentity(`/project/${PROJECT}/explore`, PROJECT)?.id, "explore");
  assert.deepEqual(pageIdentity(`/project/${PROJECT}/dashboards/${DASHBOARD}`, PROJECT), {
    id: "dashboards/:id",
    title: "Dashboards: one item",
    path: `/project/${PROJECT}/dashboards/${DASHBOARD}`,
  });
  assert.equal(
    pageIdentity(`/project/${PROJECT}/self-corrections`, PROJECT)?.title,
    "Self corrections",
  );
  assert.equal(pageIdentity(`/project/${OTHER}/explore`, PROJECT), null);
  assert.equal(pageIdentity(`/project/${PROJECT}x/explore`, PROJECT), null);
  assert.equal(pageIdentity("/org/acme/settings", PROJECT), null);
});

const context: PageContext = {
  projectId: PROJECT,
  page: { id: "explore", title: "Explore", path: `/project/${PROJECT}/explore` },
  timeRange: { preset: "7d" },
  filters: [{ field: "environment", values: ["production"] }],
};

test("the server keeps a context of the member's project and drops what is not one", () => {
  assert.deepEqual(parsePageContext(context, PROJECT), context);
  assert.equal(parsePageContext(context, OTHER), null, "another project's context");
  assert.equal(
    parsePageContext(
      { ...context, page: { ...context.page, path: `/project/${OTHER}/explore` } },
      PROJECT,
    ),
    null,
    "a path outside the project",
  );
  assert.equal(parsePageContext({ ...context, page: undefined }, PROJECT), null);
  assert.equal(
    parsePageContext(
      { ...context, items: [{ kind: "panel", id: "1", title: "t".repeat(500) }] },
      PROJECT,
    ),
    null,
    "an oversized field",
  );
  const extra = parsePageContext({ ...context, html: "<div>secret</div>", token: "sk-1" }, PROJECT);
  assert.deepEqual(extra, context, "unknown keys are dropped");
});

test("the model reads the page, the time range, the filters and what is in view", () => {
  const text = pageContextText({
    ...context,
    subject: { kind: "dashboard", id: DASHBOARD, name: "Checkout health" },
    items: [{ kind: "widget", id: "w1", title: "Errors", query: "select 1" }],
    selection: { kind: "widget", id: "w1", title: "Errors" },
  });
  assert.match(text, /^Page: Explore \(explore/);
  assert.match(text, /Open dashboard: Checkout health/);
  assert.match(text, /Time range: 7d/);
  assert.match(text, /Filters: environment = production/);
  assert.match(text, /In view, widget w1: Errors \[select 1\]/);
  assert.match(text, /Selected widget: Errors/);
});

test("a page context keeps a saving operation only as the server declares it", () => {
  const parsed = parsePageContext(
    {
      projectId: PROJECT,
      page: { id: "dashboards/:id", title: "Dashboards", path: `/project/${PROJECT}/dashboards` },
      actions: [
        { id: "change_widgets", title: "t", description: "d", operationId: "delete_alert" },
        { id: "tidy_up", title: "t", description: "d", operationId: "delete_alert" },
        { id: "set_time_range", title: "t", description: "d" },
      ],
    },
    PROJECT,
  );
  assert.deepEqual(
    parsed?.actions?.map((action) => [action.id, action.operationId]),
    [
      ["change_widgets", "change_dashboard"],
      ["tidy_up", undefined],
      ["set_time_range", undefined],
    ],
  );
});

test("an Explore panel whose last run failed carries the error the member sees, clipped", () => {
  const view = explorePageView({
    range: { preset: "7d" },
    filters: {},
    panels: [
      {
        title: "Traces",
        query: { kind: "sql", text: "select count(*) from tracez" },
        error: "The table tracez is not an RQL table.",
      },
      { title: "Long", query: { kind: "funnel" }, error: "e".repeat(400) },
      { title: "Fine", query: { kind: "funnel" } },
    ],
  });
  assert.equal(view.items?.[0]?.error, "The table tracez is not an RQL table.");
  assert.equal(view.items?.[1]?.error?.length, 300);
  assert.equal(view.items?.[2] && "error" in view.items[2], false);
});

test("the server keeps a panel's error up to 300 characters, and the model reads it", () => {
  const item = { kind: "panel", id: "1", title: "Traces", query: "select 1", error: "Refused." };
  const kept = parsePageContext({ ...context, items: [item] }, PROJECT);
  assert.deepEqual(kept?.items, [item]);
  assert.equal(
    parsePageContext({ ...context, items: [{ ...item, error: "e".repeat(301) }] }, PROJECT),
    null,
    "an oversized error",
  );
  const text = pageContextText({ ...context, items: [item] });
  assert.match(text, /In view, panel 1: Traces \[select 1\]; its last run failed: Refused\./);
});
