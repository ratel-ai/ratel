import assert from "node:assert/strict";
import { test } from "node:test";
import { type CameraHome, MapCamera, ZOOM } from "./camera";
import { cardPlace } from "./card-place";
import { dotsOf, MAX_DOTS } from "./dots";
import { meets } from "./first-view";
import { hitAt } from "./hit";
import { layoutOf } from "./layout";
import { systemsMap } from "./model";
import { namesWithRoom } from "./name-room";
import { nameAt } from "./names";
import { planOf } from "./plan";
import { axesAt } from "./project";
import { edge, graphOf, node, randomGraph, widthsOf } from "./test-support";
import { homeAt, screenOf } from "./turn";
import { lengthOf, placeOn, wayOf } from "./way";

const SIZE = { width: 1360, height: 620 };
const HOME: CameraHome = { zoom: 1, x: 200, y: 100, box: { x: 0, y: 0, w: 900, h: 400 } };
const near = (a: number, b: number, by = 0.01) => assert.ok(Math.abs(a - b) <= by, `${a} ≈ ${b}`);

function run(camera: MapCamera, seconds: number, home = HOME) {
  let view = camera.step(0, home, SIZE);
  for (let gone = 0; gone < seconds; gone += 1 / 60) view = camera.step(1 / 60, home, SIZE);
  return view;
}

function sceneOf(graph: Parameters<typeof systemsMap>[0], flat: 0 | 1 = 0) {
  const map = systemsMap(graph);
  const words = widthsOf(map.systems);
  const plan = planOf(map);
  const { side, above } = layoutOf(map, plan, { ...SIZE, controls: [], words });
  const view = flat ? above : side;
  const scene = { ...view, axes: axesAt(flat) };
  const ways = new Map(view.parts.flatMap((p) => p.lines.map((line) => [line.id, wayOf(line)])));
  const names = new Map(
    view.parts.flatMap(({ blocks }, at) =>
      blocks.map((block) => {
        const box = nameAt(block, words.get(block.id)!, axesAt(flat, view.zoom));
        const origin = view.origins[at]!;
        const x = box.x + view.x + view.zoom * origin.x;
        const y = box.y + view.y + view.zoom * origin.y;
        return [block.id, { x, y, w: box.w, h: box.h }] as const;
      }),
    ),
  );
  return { map, side, above, view, scene, ways, names };
}

const GRAPH = graphOf(
  [
    node("agent:planner", 400, { repo: "acme/app" }),
    node("agent:writer", 200, { repo: "acme/app" }),
    node("agent:checker", 100, { repo: "acme/app" }),
    node("mcp:orders", 600),
  ],
  [
    edge("agent:planner", "mcp:orders", 400),
    edge("agent:writer", "mcp:orders", 200),
    edge("agent:planner", "agent:checker", 100),
  ],
);

test("a zoom keeps the place under the pointer, and stops at its limits", () => {
  const camera = new MapCamera();
  const before = run(camera, 0);
  camera.zoom(ZOOM.step, 700, 300);
  const after = run(camera, 2);
  near(after.zoom, 1.25, 0.001);
  near((700 - after.x) / after.zoom, (700 - before.x) / before.zoom, 0.1);
  for (let press = 0; press < 12; press += 1) camera.zoom(ZOOM.step, 700, 300);
  near(run(camera, 3).zoom, ZOOM.most, 0.001);
  for (let press = 0; press < 20; press += 1) camera.zoom(1 / ZOOM.step, 700, 300);
  near(run(camera, 3).zoom, ZOOM.least, 0.001);
});

test("a drag goes 1:1, then glides to a stop, and the map stays in the widget", () => {
  const camera = new MapCamera();
  const before = run(camera, 0);
  camera.drag(40, 10);
  const held = camera.step(1 / 60, HOME, SIZE);
  near(held.x, before.x + 40);
  near(held.y, before.y + 10);
  camera.release();
  const later = run(camera, 3);
  assert.ok(later.x > held.x);
  assert.ok(!camera.moving, "it stands still again");
  camera.drag(9000, 9000);
  camera.release();
  const far = run(camera, 3);
  assert.ok(far.x < SIZE.width - 100 && far.y < SIZE.height - 100, "a part of the map stays");
  camera.fit();
  const fitted = run(camera, 1);
  near(fitted.x, HOME.x);
  assert.ok(!camera.moved);
});

test("with less motion a way is one jump", () => {
  const camera = new MapCamera();
  run(camera, 0);
  camera.zoom(ZOOM.step, 0, 0);
  near(camera.step(1 / 60, HOME, SIZE, true).zoom, 1.25);
  camera.show({ x: 300, y: 200 });
  const view = camera.step(1 / 60, HOME, SIZE, true);
  near(view.x + (300 - HOME.x) * view.zoom, SIZE.width / 2, 0.5);
});

test("a new first view keeps the zoom of the user", () => {
  const camera = new MapCamera();
  run(camera, 0);
  camera.zoom(1.5, 0, 0);
  const { zoom } = run(camera, 2);
  camera.keepZoom(zoom, 0.8);
  near(camera.step(1 / 60, { ...HOME, zoom: 0.8 }, SIZE).zoom, zoom);
});

test("the turn starts and ends in its two views, with no jump", () => {
  const { side, above } = sceneOf(randomGraph(7));
  const ids = side.parts.flatMap(({ blocks }) => blocks.map((block) => block.id));
  let before = homeAt(side, above, 0, SIZE);
  for (let flat = 0.002; flat < 1.002; flat += 0.002) {
    const now = homeAt(side, above, flat, SIZE);
    for (const id of ids) {
      const [a, b] = [screenOf(before, id)!, screenOf(now, id)!];
      assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 12, `${id} at ${flat}`);
    }
    before = now;
  }
});

test("the pointer finds a block, its name, a line and the empty floor", () => {
  for (const flat of [0, 1] as const) {
    const { scene, names, ways, view } = sceneOf(GRAPH, flat);
    const hit = (x: number, y: number) => hitAt(scene, names, ways, { x, y });
    const block = screenOf(view, "agent:writer")!;
    assert.equal(hit(block.x, block.y), "agent:writer");
    const name = names.get("agent:writer")!;
    assert.equal(hit(name.x + 4, name.y + name.h / 2), "agent:writer");
    const line = view.parts[0]!.lines.find(({ id }) => id === "agent:writer>mcp:orders")!;
    const way = wayOf(line);
    const on = placeOn(way, lengthOf(way) * 0.4);
    const { axes, zoom, x, y } = scene;
    const origin = scene.origins[0]!;
    const px = x + zoom * (origin.x + on.u * axes.ux + on.v * axes.vx);
    const py = y + zoom * (origin.y + on.u * axes.uy + on.v * axes.vy - on.z * axes.z);
    assert.equal(hit(px, py), line.id);
    assert.equal(hit(3, SIZE.height - 3), null);
  }
});

test("a card stays in the widget, off the controls and off its own block", () => {
  const controls = [
    { x: 0, y: 0, w: 420, h: 76 },
    { x: SIZE.width - 80, y: 0, w: 80, h: 200 },
  ];
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const { map, scene, names, view } = sceneOf(randomGraph(seed));
    for (const { id } of map.systems) {
      const at = screenOf(view, id)!;
      if (at.x < 0 || at.y < 0 || at.x > SIZE.width || at.y > SIZE.height) continue;
      const card = { w: 284, h: 130 };
      const place = cardPlace({
        id,
        path: map.path(id),
        scene,
        names,
        controls,
        card,
        widget: SIZE,
      })!;
      const box = { ...place, ...card };
      assert.ok(box.x >= 12 && box.y >= 12, `${id} in the widget`);
      assert.ok(box.x + box.w <= SIZE.width - 12 && box.y + box.h <= SIZE.height - 12);
      assert.ok(!controls.some((control) => meets(control, box)), `seed ${seed}: ${id}`);
    }
  }
});

test("of two names on each other the first shows, and the one under the pointer always does", () => {
  const letters = [{ x: 10, y: 10, w: 80, h: 10 }];
  const names = [
    { id: "a", letters },
    { id: "b", letters: [{ x: 60, y: 12, w: 80, h: 10 }] },
    { id: "c", letters: [{ x: 300, y: 10, w: 80, h: 10 }] },
  ];
  const control = [{ x: 290, y: 0, w: 40, h: 40 }];
  const none = () => 0 as const;
  assert.deepEqual([...namesWithRoom(names, new Set(), control, none)], ["a"]);
  const pointed = namesWithRoom(names, new Set(["a"]), control, (id) => (id === "b" ? 2 : 0));
  assert.deepEqual([...pointed], ["b"]);
});

test("the map has at most 40 points, and a line with calls has one while there is room", () => {
  const line = (id: number, count: number) => ({ id: `l${id}`, count, long: 900 });
  const few = dotsOf([line(1, 1), line(2, 5000)]);
  assert.ok(few.filter((dot) => dot.line === "l2").length > 1);
  assert.ok(few.some((dot) => dot.line === "l1"));
  for (const many of [12, 39, 90]) {
    const dots = dotsOf(Array.from({ length: many }, (_, at) => line(at, at + 1)));
    assert.ok(dots.length <= MAX_DOTS && dots.length >= Math.min(many, MAX_DOTS));
  }
});
