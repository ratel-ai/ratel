import assert from "node:assert/strict";
import { test } from "node:test";
import {
  changeLayout,
  defaultLayout,
  OVERVIEW_WIDGETS,
  type OverviewLayout,
  offeredWidgets,
  SETUP_CATALOG,
  visibleWidgets,
  WIDGET_CATALOG,
} from "../domain/layout";
import { layoutChangeSchema, readArrangement, storeArrangement } from "../domain/stored";

const order = (layout: ReturnType<typeof defaultLayout>) =>
  visibleWidgets(layout).map(({ id }) => id);

test("the Overview's setup offers the agent's block, on top and as wide as the grid", () => {
  assert.ok(OVERVIEW_WIDGETS.includes("agent"));
  assert.equal(offeredWidgets(false), WIDGET_CATALOG);
  assert.equal(offeredWidgets(true), SETUP_CATALOG);
  assert.ok(!WIDGET_CATALOG.some(({ id }) => id === "agent"), "without the switch, no block");
  const layout = defaultLayout(SETUP_CATALOG);
  assert.deepEqual(order(layout), ["agent", ...order(defaultLayout(WIDGET_CATALOG))]);
  const [agent] = layout;
  assert.deepEqual([agent.x, agent.y, agent.w], [0, 0, 12]);
});

test("a saved layout without the block gets it on top: the others make room", () => {
  const saved = storeArrangement({ layout: defaultLayout(WIDGET_CATALOG), kept: [] });
  const { layout } = readArrangement(saved, SETUP_CATALOG);
  assert.equal(order(layout)[0], "agent");
  const agent = layout.find(({ id }) => id === "agent");
  const metrics = layout.find(({ id }) => id === "metrics");
  assert.ok(agent && metrics);
  assert.equal(agent.y, 0);
  assert.equal(metrics.y, agent.h, "the metrics go under it");
});

test("with the switch off again, the block is kept but not drawn, and cannot be changed", () => {
  const saved = storeArrangement({ layout: defaultLayout(SETUP_CATALOG), kept: [] });
  const off = readArrangement(saved, WIDGET_CATALOG);
  assert.ok(!off.layout.some(({ id }) => id === "agent"));
  assert.deepEqual(
    off.kept.map(({ id }) => id),
    ["agent"],
  );
  assert.equal(
    layoutChangeSchema(WIDGET_CATALOG).safeParse({ kind: "remove", widget: "agent" }).success,
    false,
  );
});

test("the map is 11 rows high by default, and a stored layout keeps its own height until reset", () => {
  const rows = (layout: OverviewLayout) => visibleWidgets(layout).map(({ id, y, h }) => [id, y, h]);
  const tall = defaultLayout(SETUP_CATALOG);
  assert.deepEqual(rows(tall), [
    ["agent", 0, 10],
    ["metrics", 10, 3],
    ["topology", 13, 11],
    ["health", 24, 6],
    ["attention", 24, 6],
    ["alerts", 30, 4],
  ]);
  const old = changeLayout(
    tall,
    { kind: "resize", widget: "topology", w: 12, h: 7 },
    SETUP_CATALOG,
  );
  const saved = readArrangement(storeArrangement({ layout: old, kept: [] }), SETUP_CATALOG);
  assert.deepEqual(rows(saved.layout), rows(old));
  assert.deepEqual(changeLayout(saved.layout, { kind: "reset" }, SETUP_CATALOG), tall);
});
