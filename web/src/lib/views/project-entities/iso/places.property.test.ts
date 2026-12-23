import assert from "node:assert/strict";
import { test } from "node:test";
import { aboveOf } from "./above";
import { meets, type View } from "./first-view";
import { layoutOf } from "./layout";
import { systemsMap } from "./model";
import { type Box, nameAt, rowsAt } from "./names";
import { type Block, type Places, placesOf } from "./places";
import { planOf } from "./plan";
import { axesAt, onScreen } from "./project";
import { BLOCK, PITCH, PLATE, ROOM } from "./sizes";
import { edge, graphOf, node, randomGraph, shuffled, widthsOf } from "./test-support";
import { screenOf } from "./turn";

/** The last one has a full block next to a full block in its row. */
const SEEDS = [...Array.from({ length: 150 }, (_, at) => at + 1), 698];
const ZOOM = 0.9;

function drawn(seed: number, graph = randomGraph(seed)) {
  const map = systemsMap(graph);
  const plan = planOf(map);
  const words = widthsOf(map.systems);
  const rowsOf = (id: string) => rowsAt(ZOOM, map.system(id)?.unhealthy ?? false);
  const side = plan.map((part) => placesOf(part, words, axesAt(0, ZOOM)));
  const above = side.map((places) => aboveOf(places, words, ZOOM, rowsOf));
  return { graph, map, plan, words, rowsOf, side, above };
}

const square = ({ u, v, side }: Block, less = 0): Box => {
  const half = side / 2 - less;
  return { x: u - half, y: v - half, w: 2 * half, h: 2 * half };
};

/** The straight pieces of a line, as boxes on the floor. */
const pieces = ({ id, corners, width }: Places["lines"][number]): Box[] =>
  corners.slice(1).map((b, at) => {
    const a = corners[at]!;
    const along = Math.abs(a.v - b.v) < 0.01;
    assert.ok(
      along || Math.abs(a.u - b.u) < 0.01,
      `${id} follows the axes of the floor: ${JSON.stringify(corners)}`,
    );
    const [wide, deep] = along ? [0, width / 2] : [width / 2, 0];
    return {
      x: Math.min(a.u, b.u) - wide,
      y: Math.min(a.v, b.v) - deep,
      w: Math.abs(a.u - b.u) + 2 * wide,
      h: Math.abs(a.v - b.v) + 2 * deep,
    };
  });

test("the order of the graph does not change the map", () => {
  for (const seed of SEEDS.slice(0, 40)) {
    const { graph, side } = drawn(seed);
    assert.deepEqual(drawn(seed, shuffled(graph, seed)).side, side, `seed ${seed}`);
  }
});

test("each system is on the map one time, or in one +N more", () => {
  for (const seed of SEEDS) {
    const { graph, map, side } = drawn(seed);
    const onMap = side.flatMap(({ blocks }) => blocks.map((block) => block.id));
    const all = onMap.flatMap((id) => map.system(id)?.folded?.map((one) => one.id) ?? [id]);
    assert.deepEqual(all.sort(), graph.nodes.map((node) => node.id).sort(), `seed ${seed}`);
  }
});

test("blocks and plates do not overlap, and a block lies on its own plate", () => {
  for (const seed of SEEDS) {
    const { map, side, above } = drawn(seed);
    for (const { blocks, plates } of [...side, ...above]) {
      const solid = [...blocks.map((block) => square(block))];
      const floors = plates.map(({ u, v, w, d }) => ({ x: u, y: v, w, h: d }));
      for (const boxes of [solid, floors])
        boxes.forEach((box, at) => {
          for (const other of boxes.slice(at + 1)) assert.ok(!meets(box, other), `seed ${seed}`);
        });
      blocks.forEach((block, at) => {
        const box = solid[at]!;
        const home = plates.findIndex((plate) => plate.id === map.system(block.id)?.plate);
        assert.equal(home === -1, block.last);
        floors.forEach((floor, index) => {
          if (index !== home) assert.ok(!meets(box, floor), `seed ${seed} ${block.id}`);
          else
            assert.ok(
              box.x >= floor.x &&
                box.y >= floor.y &&
                box.x + box.w <= floor.x + floor.w &&
                box.y + box.h <= floor.y + floor.h,
              `seed ${seed} ${block.id} on its plate`,
            );
        });
      });
    }
  }
});

test("a line joins its two systems and goes through no other block", () => {
  for (const seed of SEEDS) {
    const { side, above } = drawn(seed);
    for (const { blocks, lines } of [...side, ...above])
      for (const line of lines) {
        const own = pieces(line);
        const at = (id: string) => blocks.find((block) => block.id === id)!;
        const touches = (id: string, corner: { u: number; v: number }) =>
          meets(square(at(id), -0.6), { x: corner.u, y: corner.v, w: 0, h: 0 });
        assert.ok(touches(line.from, line.corners[0]!), `seed ${seed} ${line.id} start`);
        assert.ok(touches(line.to, line.corners.at(-1)!), `seed ${seed} ${line.id} end`);
        for (const block of blocks) {
          if (block.id === line.from || block.id === line.to) continue;
          const box = square(block, 0.01);
          assert.ok(
            !own.some((piece) => meets(piece, box)),
            `seed ${seed} ${line.id} through ${block.id}`,
          );
        }
      }
  }
});

test("a line bends with a radius of 12 or more, and its full width ends under its last system", () => {
  const graphs = [
    ...SEEDS.map((seed) => randomGraph(seed)),
    ...[2, 3, 4, 6, 9].map((count) => ownServers(count)),
  ];
  graphs.forEach((graph, at) => {
    const { side, above } = drawn(at, graph);
    for (const { blocks, lines } of [...side, ...above])
      for (const { id, to, corners, width } of lines) {
        for (const bend of bendsOf(corners)) assert.ok(bend >= 12 - 1e-6, `${at} ${id} ${bend}`);
        const last = blocks.find((block) => block.id === to)!;
        const off = Math.abs(corners.at(-1)!.v - last.v) + width / 2;
        if (last.last)
          assert.ok(off <= ROOM.last / 2 + 0.1, `${at} ${id} is ${off} off the middle`);
      }
  });
});

test("from above, a straight line ends under its last system, however full the street is", () => {
  for (const seed of [...SEEDS, 87, 986, 1770]) {
    const { map, side, words } = drawn(seed);
    const reasons = (id: string) => (map.system(id)?.unhealthy ? 2 : 1);
    for (const places of side)
      for (const zoom of [0.62, ZOOM]) {
        const { blocks, lines } = aboveOf(places, words, zoom, reasons);
        for (const { to, corners } of lines) {
          const last = blocks.find((block) => block.id === to)!;
          const off = Math.abs(corners.at(-1)!.v - last.v);
          if (last.last) assert.ok(off <= ROOM.last / 2, `seed ${seed} ${to} ${off}`);
        }
      }
  }
});

test("some agents with a server each have straight lines, all near the middle of their server", () => {
  for (const count of [2, 3, 4]) {
    const [part] = drawn(count, ownServers(count)).side;
    for (const { corners, to } of part!.lines) {
      const server = part!.blocks.find((block) => block.id === to)!;
      assert.deepEqual(bendsOf(corners), [], `${count} ${to}`);
      assert.ok(Math.abs(corners.at(-1)!.v - server.v) <= 12, `${count} ${to}`);
    }
  }
});

test("last systems stand 112 apart or more", () => {
  for (const seed of SEEDS)
    for (const { blocks } of drawn(seed).side) {
      const places = blocks.filter((block) => block.last).map((block) => block.v);
      places.sort((a, b) => a - b);
      places.slice(1).forEach((v, at) => {
        assert.ok(v - places[at]! >= PITCH.last - 1e-6, `seed ${seed}`);
      });
    }
});

/** Each agent has its own server: a row and a last system have almost the same distance. */
function ownServers(count: number) {
  const all = Array.from({ length: count }, (_, at) => at);
  return graphOf(
    all.flatMap((at) => [node(`agent:a${at}`, 90 - at), node(`mcp:s${at}`, 90 - at)]),
    all.map((at) => edge(`agent:a${at}`, `mcp:s${at}`, 90 - at)),
  );
}

/** The radius of each turn. A corner where the line goes straight on is not a turn. */
function bendsOf(corners: Places["lines"][number]["corners"]): number[] {
  const way = corners.filter((corner, at) => {
    const before = corners[at - 1];
    return !before || Math.hypot(corner.u - before.u, corner.v - before.v) > 0.01;
  });
  return way.slice(1, -1).flatMap((corner, at) => {
    const goesOn = (key: "u" | "v") =>
      Math.abs(way[at]![key] - corner[key]) < 0.01 &&
      Math.abs(way[at + 2]![key] - corner[key]) < 0.01;
    return goesOn("u") || goesOn("v") ? [] : [corner.bend];
  });
}

test("a line with more calls is not narrower", () => {
  for (const seed of SEEDS) {
    const { map, plan } = drawn(seed);
    const routes = plan
      .flatMap((part) => part.routes)
      .map(({ id, width }) => ({ width, count: map.line(id)!.count }))
      .sort((a, b) => a.count - b.count);
    routes.slice(1).forEach((route, at) => {
      assert.ok(route.width >= routes[at]!.width - 1e-9, `seed ${seed}`);
    });
  }
});

test("from above, no name lies on a line, on a block or on another name", () => {
  const axes = axesAt(1, ZOOM);
  for (const seed of SEEDS) {
    const { words, rowsOf, above } = drawn(seed);
    for (const { blocks, lines } of above) {
      const names = blocks.map((block) => ({
        id: block.id,
        rows: nameAt(block, words.get(block.id)!, axes, rowsOf(block.id)).rows,
      }));
      const scaled = ({ x, y, w, h }: Box) => ({
        x: x * ZOOM,
        y: y * ZOOM,
        w: w * ZOOM,
        h: h * ZOOM,
      });
      const solid = [
        ...lines.flatMap((line) => pieces(line).map((box) => ({ id: line.id, box: scaled(box) }))),
        ...blocks.map((block) => ({ id: block.id, box: scaled(square(block)) })),
      ];
      names.forEach(({ id, rows }, at) => {
        for (const row of rows) {
          for (const thing of solid)
            assert.ok(!meets(row, thing.box), `seed ${seed}: ${id} on ${thing.id}`);
          for (const other of names.slice(at + 1))
            for (const box of other.rows)
              assert.ok(!meets(row, box), `seed ${seed}: ${id} on ${other.id}`);
        }
      });
    }
  }
});

test("when the map fits, no control lies on a block or on a name", () => {
  const [width, height] = [1424, 516];
  const controls = [
    { x: 0, y: 0, w: 420, h: 76 },
    { x: width - 80, y: 0, w: 80, h: 200 },
    { x: 0, y: height - 44, w: 660, h: 44 },
  ];
  let fitted = 0;
  for (const seed of SEEDS.slice(0, 60)) {
    const { map, plan, words } = drawn(seed);
    if (map.systems.length === 0) continue;
    const { side, above, allRowsFrom } = layoutOf(map, plan, { width, height, controls, words });
    const rows = (zoom: number, from?: number) => (id: string) =>
      rowsAt(zoom, map.system(id)!.unhealthy, from);
    for (const view of [side, above]) {
      if (!view.fits) continue;
      fitted += 1;
      for (const box of boxesOf(
        view,
        words,
        rows(view.zoom, view === above ? allRowsFrom : undefined),
      )) {
        assert.ok(
          box.x >= 0 && box.y >= 0 && box.x + box.w <= width && box.y + box.h <= height,
          `seed ${seed} in the widget`,
        );
        assert.ok(!controls.some((control) => meets(control, box)), `seed ${seed} under a control`);
      }
    }
  }
  assert.ok(fitted > 10, `${fitted} views fit`);
});

test("in the smallest widget, a system is in the free part", () => {
  const [width, height, free] = [366, 134, 66];
  const controls = [{ x: 0, y: 0, w: width, h: free }];
  for (const seed of SEEDS.slice(0, 25)) {
    const { map, plan, words } = drawn(seed);
    if (map.systems.length === 0) continue;
    const { side, above } = layoutOf(map, plan, { width, height, controls, words });
    for (const view of [side, above]) {
      const seen = map.systems.some(({ id }) => {
        const { x, y } = screenOf(view, id)!;
        return x > 0 && x < width && y > free && y < height;
      });
      assert.ok(seen, `seed ${seed}`);
    }
  }
});

/** The names, and the flat top of each block, in px of the widget. */
function boxesOf(view: View, words: ReturnType<typeof widthsOf>, rowsOf: (id: string) => number) {
  const axes = axesAt(view.flat, view.zoom);
  return view.parts.flatMap(({ blocks }, at) => {
    const { x: ox, y: oy } = view.origins[at]!;
    const placed = (box: Box) => ({
      ...box,
      x: box.x + view.x + ox * view.zoom,
      y: box.y + view.y + oy * view.zoom,
    });
    return blocks.flatMap((block) => {
      const { x, y } = onScreen(axes, block.u, block.v, block.z + block.high);
      const half = block.side * BLOCK.corner * view.zoom;
      return [
        ...nameAt(block, words.get(block.id)!, axes, rowsOf(block.id)).rows.map(placed),
        placed({ x: x - half, y: y - half / 2, w: 2 * half, h: half }),
      ];
    });
  });
}

test("plates have room for their corners", () => {
  for (const seed of SEEDS)
    for (const { plates } of drawn(seed).side)
      for (const { w, d } of plates) assert.ok(Math.min(w, d) >= 2 * PLATE.corner);
});
