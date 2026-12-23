import assert from "node:assert/strict";
import { test } from "node:test";
import { systemsMap } from "./model";
import { MAX_DEPTH, planOf, readingOrder } from "./plan";
import { edge, graphOf, node } from "./test-support";
import {
  accessibleName,
  cardFacts,
  factsText,
  lineText,
  matchingSystems,
  reasonSentence,
  valueText,
} from "./words";

const app = { repo: "acme/app" };
const seatsOf = (graph: Parameters<typeof systemsMap>[0]) =>
  planOf(systemsMap(graph)).flatMap((part) => part.plates.flatMap((plate) => plate.seats));

test("callers with no repository stand on one plate, whatever their kind", () => {
  const graph = graphOf(
    [
      node("project", 40),
      node("agent:planner", 30),
      node("task:digest", 20),
      node("mcp:orders", 90),
    ],
    [edge("project", "mcp:orders", 40), edge("agent:planner", "mcp:orders", 30)],
  );
  const [part] = systemsMap(graph).parts;
  assert.deepEqual(
    part?.plates.map((plate) => plate.title),
    ["No linked repository"],
  );
  assert.deepEqual(planOf(systemsMap(graph))[0]?.lasts, ["mcp:orders"]);
});

test("a server of a repository stands on its plate, in the last column", () => {
  const graph = graphOf(
    [
      node("agent:planner", 30, app),
      node("agent:writer", 20, app),
      node("mcp:orders", 90, app),
      node("agent:other", 10, { repo: "acme/ops" }),
    ],
    [
      edge("agent:planner", "agent:writer", 20),
      edge("agent:planner", "mcp:orders", 30),
      edge("agent:other", "mcp:orders", 10),
    ],
  );
  const [part] = planOf(systemsMap(graph));
  const seat = part?.plates[0]?.seats.find(({ id }) => id === "mcp:orders");
  assert.equal(seat?.column, 2);
  assert.deepEqual(part?.lasts, []);
  const routes = new Map(part?.routes.map((route) => [route.id, route]));
  // The writer is in its row, so the planner goes around it. The other plate comes by the street.
  assert.equal(routes.get("agent:planner>mcp:orders")?.out, "around");
  assert.equal(routes.get("agent:other>mcp:orders")?.into, "lane");
});

test("streams that share a plate are one part", () => {
  const graph = graphOf(
    [
      node("agent:a", 30, app),
      node("agent:b", 20, app),
      node("agent:c", 10),
      node("mcp:x", 30),
      node("mcp:y", 20),
      node("mcp:z", 10),
    ],
    [edge("agent:a", "mcp:x", 30), edge("agent:b", "mcp:y", 20), edge("agent:c", "mcp:z", 10)],
  );
  const parts = systemsMap(graph).parts.map((part) => part.systems.map(({ id }) => id).sort());
  assert.deepEqual(parts, [
    ["agent:a", "agent:b", "mcp:x", "mcp:y"],
    ["agent:c", "mcp:z"],
  ]);
});

test("a system with no line stands after the ones with lines", () => {
  const graph = graphOf(
    [
      node("agent:alone", 900, app),
      node("agent:planner", 5, app),
      node("mcp:alone", 800),
      node("mcp:orders", 5),
    ],
    [edge("agent:planner", "mcp:orders", 5)],
  );
  assert.deepEqual(readingOrder(planOf(systemsMap(graph))), [
    "agent:planner",
    "agent:alone",
    "mcp:orders",
    "mcp:alone",
  ]);
});

test("a cycle of handoffs ends, and a handoff to itself has no line", () => {
  const graph = graphOf(
    [node("agent:a", 30, app), node("agent:b", 20, app)],
    [edge("agent:a", "agent:b", 20), edge("agent:b", "agent:a", 5), edge("agent:a", "agent:a", 90)],
  );
  const [part] = planOf(systemsMap(graph));
  assert.deepEqual(
    part?.routes.map(({ id, out }) => [id, out]),
    [
      ["agent:a>agent:b", "row"],
      ["agent:b>agent:a", "around"],
    ],
  );
});

test("a long chain stops after the last column", () => {
  const names = ["a", "b", "c", "d", "e", "f"].map((name) => `agent:${name}`);
  const seats = seatsOf(
    graphOf(
      names.map((id) => node(id, 10, app)),
      names.slice(1).map((id, at) => edge(names[at]!, id, 10)),
    ),
  );
  assert.equal(Math.max(...seats.map((seat) => seat.column)), MAX_DEPTH);
  assert.equal(new Set(seats.map((seat) => `${seat.column},${seat.row}`)).size, names.length);
});

test("the quiet systems of a large plate fold, and a full plate keeps the busiest", () => {
  const busy = Array.from({ length: 6 }, (_, at) => node(`agent:busy${at}`, 1000, app));
  const quiet = [
    node("agent:quiet1", 3, app),
    node("agent:quiet2", 2, { ...app, costUsd: 0.5 }),
    node("agent:broken", 1, { ...app, errorRate: 1 }),
    node("agent:rare", 20, app),
  ];
  const map = systemsMap(graphOf([...busy, ...quiet]));
  const more = map.systems.find((system) => system.folded);
  assert.deepEqual(
    more?.folded?.map(({ id }) => id),
    ["agent:quiet1", "agent:quiet2"],
  );
  assert.deepEqual([more?.name, valueText(more!)], ["+2 more", "5 runs"]);
  assert.equal(systemsMap(graphOf(quiet)).systems.length, 4, "a small plate keeps all");

  const full = systemsMap(
    graphOf(Array.from({ length: 24 }, (_, at) => node(`agent:n${at}`, 100 + at, app))),
  );
  assert.equal(full.systems.length, 12);
  assert.equal(full.systems.find((system) => system.folded)?.name, "+13 more");
  assert.ok(full.system("agent:n23") && !full.system("agent:n0"));
});

test("the second row says why a system needs a look, and the third has the other facts", () => {
  const failing = node("agent:a", 43, { errorRate: 0.14, p95Ms: 9_600, costUsd: 5.5 });
  const slow = node("agent:b", 1240, { errorRate: 0.051, p95Ms: 51_200 });
  const wrong = node("agent:c", 128, { evals: { correct: 0.7, cases: 20 } });
  const fine = node("agent:d", 1, { costUsd: 112.78, p95Ms: 12_500 });
  const client = node("client:e", 84);
  const map = systemsMap(graphOf([failing, slow, wrong, fine, client]));
  const says = (id: string) => {
    const system = map.system(id)!;
    return [valueText(system), factsText(system), reasonSentence(system)];
  };
  assert.deepEqual(says("agent:a"), [
    "14% failed",
    "43 runs · $5.50 · 9.6s",
    "14% of 43 runs failed. The line is 5%.",
  ]);
  assert.deepEqual(says("agent:b"), [
    "51.2s",
    "1,240 runs · 5.1% failed",
    "The slowest 5% take 51.2s or more. The line is 30s.",
  ]);
  assert.deepEqual(says("agent:c"), [
    "70% of evals pass",
    "128 runs · 0% failed",
    "70% of 20 evals pass. The line is 75%.",
  ]);
  assert.deepEqual(says("agent:d"), ["1 run", "$112.78 · 12.5s · 0% failed", null]);
  assert.deepEqual(says("client:e"), ["84 calls", "", null]);
  assert.equal(accessibleName(map.system("agent:a")!), "a, 14% failed, needs a look");
  assert.deepEqual(
    cardFacts(map.system("agent:c")!).map(({ text, tone }) => `${text} ${tone}`),
    ["0% plain", "– none", "– none", "70% · 20 cases look"],
  );
});

test("find looks inside +N more, and a line says its calls or its handoffs", () => {
  const names = Array.from({ length: 6 }, (_, at) => node(`agent:busy${at}`, 1000, app));
  const graph = graphOf(
    [...names, node("agent:tiny_one", 2, app), node("agent:tiny_two", 1, app), node("mcp:x", 9)],
    [edge("agent:busy0", "mcp:x", 1), edge("agent:busy0", "agent:busy1", 128)],
  );
  const map = systemsMap(graph);
  assert.deepEqual(
    matchingSystems(map, " TINY_one ").map(({ name }) => name),
    ["+2 more"],
  );
  assert.deepEqual(matchingSystems(map, "  "), []);
  assert.deepEqual(map.lines.map(lineText), ["128 handoffs", "1 call, 0 errors"]);
  assert.deepEqual([...map.path("agent:busy1")].sort(), [
    "agent:busy0",
    "agent:busy0>agent:busy1",
    "agent:busy1",
  ]);
});
