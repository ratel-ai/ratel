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
  assert.deepEqual(offeredWidgets({ setup: false }), WIDGET_CATALOG);
  assert.deepEqual(offeredWidgets({ setup: true }), SETUP_CATALOG);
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

test("with the isometric map the map is 11 rows high, and only the default and reset change", () => {
  const places = (layout: OverviewLayout) =>
    visibleWidgets(layout).map(({ id, x, y, w, h }) => [id, x, y, w, h]);
  const flat = offeredWidgets({ setup: true });
  const isometric = offeredWidgets({ setup: true, isometricMap: true });
  const old = defaultLayout(flat);
  const tall = defaultLayout(isometric);
  assert.equal(old.find(({ id }) => id === "topology")?.h, 7);
  assert.equal(tall.find(({ id }) => id === "topology")?.h, 11);
  assert.deepEqual(
    places(tall),
    places(old).map(([id, x, y, w, h]) => {
      if (id === "topology") return [id, x, y, w, 11];
      return [id, x, Number(y) >= 20 ? Number(y) + 4 : y, w, h];
    }),
    "what is under the map goes down by the four rows",
  );
  const saved = readArrangement(storeArrangement({ layout: old, kept: [] }), isometric);
  assert.deepEqual(places(saved.layout), places(old), "a stored layout stays");
  assert.deepEqual(changeLayout(saved.layout, { kind: "reset" }, isometric), tall);
});
