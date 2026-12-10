import assert from "node:assert/strict";
import { test } from "node:test";
import { leadBlock } from "../domain/layout";

const place = (id: string, x: number, y: number, w: number, h: number) => ({ id, x, y, w, h });

test("the agent's block on top and as wide as the grid leads, and the widgets under it move up", () => {
  const { lead, rest } = leadBlock([
    place("agent", 0, 0, 12, 10),
    place("kpis", 0, 10, 12, 4),
    place("health", 0, 14, 6, 8),
  ]);
  assert.equal(lead?.id, "agent");
  assert.deepEqual(
    rest.map(({ id, y }) => [id, y]),
    [
      ["kpis", 0],
      ["health", 4],
    ],
  );
});

test("a block that is not on top or not as wide stays in the grid", () => {
  for (const agent of [place("agent", 0, 4, 12, 10), place("agent", 0, 0, 8, 10)]) {
    const cards = [agent, place("kpis", 0, 14, 12, 4)];
    const { lead, rest } = leadBlock(cards);
    assert.equal(lead, null);
    assert.deepEqual(rest, cards);
  }
});

test("without the agent's block nothing leads", () => {
  const cards = [place("kpis", 0, 0, 12, 4)];
  assert.deepEqual(leadBlock(cards), { lead: null, rest: cards });
});
