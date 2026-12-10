import assert from "node:assert/strict";
import { test } from "node:test";
import {
  defaultLayout,
  OVERVIEW_WIDGETS,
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
