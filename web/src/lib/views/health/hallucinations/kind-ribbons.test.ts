import assert from "node:assert/strict";
import { test } from "node:test";
import { KIND_RIBBON_GEOMETRY, kindRibbons } from "@/lib/views/health/hallucinations/kind-ribbons";

const { rowHeight, source, width, minBand } = KIND_RIBBON_GEOMETRY;

test("each kind's ribbon is as thick as its share of the group, stacked where it leaves, centred on its row where it arrives", () => {
  const drawing = kindRibbons([30, 10], "side");
  assert.equal(drawing.height, 2 * rowHeight);
  assert.equal(drawing.width, width);
  const [first, second] = drawing.ribbons;
  assert.equal(first!.thickness, 0.75 * source);
  assert.equal(second!.thickness, 0.25 * source);
  // Beside the group's row, the bundle leaves from the middle, in order and without gaps.
  assert.equal(first!.y0, drawing.height / 2 - source / 2);
  assert.equal(second!.y0, first!.y0 + first!.thickness);
  // Each arrives centred on its kind's row.
  assert.equal(first!.y1, rowHeight / 2 - first!.thickness / 2);
  assert.equal(second!.y1, rowHeight + rowHeight / 2 - second!.thickness / 2);
  assert.match(first!.path, /^M0 /);
});

test("under the group's row, the bundle leaves from the top", () => {
  const drawing = kindRibbons([1, 1], "under");
  assert.equal(drawing.ribbons[0]!.y0, 0);
});

test("a sliver of a kind still shows, and nothing found draws nothing", () => {
  const drawing = kindRibbons([1000, 1], "side");
  assert.equal(drawing.ribbons[1]!.thickness, minBand);
  assert.deepEqual(kindRibbons([], "side").ribbons, []);
  assert.deepEqual(
    kindRibbons([0, 0], "side").ribbons.map((ribbon) => ribbon.thickness),
    [minBand, minBand],
  );
});
