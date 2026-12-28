import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutOf } from "./layout";
import { systemsMap } from "./model";
import { type Box, rowsAt } from "./names";
import { planOf } from "./plan";
import { edge, graphOf, node, widthsOf } from "./test-support";

const app = { repo: "acme/support" };

/** `count` agents in rows, each with a second agent, and two providers. The first one fails. */
function graphWith(count: number) {
  const all = Array.from({ length: count }, (_, at) => at);
  return graphOf(
    [
      ...all.flatMap((at) => [
        node(`agent:first_${at}`, 400 - at, { ...app, errorRate: at === 0 ? 0.14 : 0 }),
        node(`agent:second_${at}`, 300 - at, app),
      ]),
      node("llm:one", 900),
      node("llm:two", 800),
    ],
    all.flatMap((at) => [
      edge(`agent:first_${at}`, `agent:second_${at}`, 300 - at),
      edge(`agent:second_${at}`, at % 2 ? "llm:one" : "llm:two", 300 - at),
    ]),
  );
}

function firstRows(height: number, controls: Box[] = []) {
  const map = systemsMap(graphWith(5));
  const { above, allRowsFrom } = layoutOf(map, planOf(map), {
    width: 1374,
    height,
    controls,
    words: widthsOf(map.systems),
  });
  const rows = (needsLook: boolean, zoom = above.zoom) => rowsAt(zoom, needsLook, allRowsFrom);
  return { above, rows };
}

test("from above, each system has its second row when the full map fits with it", () => {
  const { above, rows } = firstRows(380);
  assert.ok(above.fits && above.zoom < 0.88, `${above.zoom}`);
  assert.deepEqual([rows(true), rows(false)], [2, 2]);
  // The user zooms out: only the reasons stay.
  assert.deepEqual([rows(true, 0.5), rows(false, 0.5)], [2, 1]);
});

test("from above, the map goes away from a control before it hides a number", () => {
  const find = { x: 0, y: 0, w: 404, h: 76 };
  const { above, rows } = firstRows(380, [find]);
  assert.ok(above.fits);
  assert.equal(rows(false), 2);
});

test("from above, only a system that needs a look has its second row when the map does not fit", () => {
  const { above, rows } = firstRows(240);
  assert.ok(!above.fits);
  assert.deepEqual([rows(true), rows(false)], [2, 1]);
  // One step of the zoom button shows the others.
  assert.deepEqual([rows(true, above.zoom * 1.25), rows(false, above.zoom * 1.25)], [2, 2]);
});
