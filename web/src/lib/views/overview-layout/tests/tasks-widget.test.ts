import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ALL_WIDGETS,
  defaultLayout,
  OVERVIEW_WIDGETS,
  offeredWidgets,
  visibleWidgets,
  WIDGET_CATALOG,
  WIDGET_TITLES,
} from "../domain/layout";
import { readArrangement, storeArrangement } from "../domain/stored";

const ids = (offered: ReturnType<typeof offeredWidgets>) => offered.map(({ id }) => id);

test("Successful tasks is offered only while sentimentAnalysis is on", () => {
  assert.ok(OVERVIEW_WIDGETS.includes("tasks"));
  assert.equal(WIDGET_TITLES.tasks, "Successful tasks");
  assert.ok(!ids(offeredWidgets(false)).includes("tasks"));
  assert.ok(!ids(offeredWidgets(true)).includes("tasks"));
  assert.ok(ids(offeredWidgets(false, { tasks: true })).includes("tasks"));
  assert.ok(ids(offeredWidgets(true, { tasks: true })).includes("tasks"));
  // MCP's widget parameter lists it whatever is offered.
  assert.ok(ids(ALL_WIDGETS).includes("tasks"));
});

test("a new layout has it under the alerts", () => {
  const order = visibleWidgets(defaultLayout(offeredWidgets(false, { tasks: true }))).map(
    ({ id }) => id,
  );
  assert.equal(order.at(-1), "tasks");
  assert.equal(order.at(-2), "alerts");
});

test("a layout saved before it still reads, with the widget at the bottom", () => {
  // Health moved to the top, Topology removed: somebody's own page, saved without the widget.
  const saved = storeArrangement({
    layout: defaultLayout(WIDGET_CATALOG).map((place) =>
      place.id === "topology" ? { ...place, removed: true } : place,
    ),
    kept: [],
  });
  const before = readArrangement(saved, WIDGET_CATALOG).layout;
  const after = readArrangement(saved, offeredWidgets(false, { tasks: true })).layout;
  const visible = visibleWidgets(after);
  assert.equal(visible.at(-1)?.id, "tasks");
  const bottom = Math.max(...visibleWidgets(before).map(({ y, h }) => y + h), 0);
  assert.equal(visible.at(-1)?.y, bottom);
  // Everything else stays where the person left it.
  for (const place of before) {
    const now = after.find(({ id }) => id === place.id);
    assert.deepEqual(now, place);
  }
});

test("turned off again, a layout with it reads without it, and keeps its place for later", () => {
  const on = offeredWidgets(false, { tasks: true });
  const saved = storeArrangement(readArrangement(undefined, on));
  const off = readArrangement(saved, offeredWidgets(false));
  assert.ok(!off.layout.some(({ id }) => id === "tasks"));
  assert.ok(off.kept.some(({ id }) => id === "tasks"));
  const back = readArrangement(storeArrangement(off), on);
  assert.equal(visibleWidgets(back.layout).at(-1)?.id, "tasks");
});
