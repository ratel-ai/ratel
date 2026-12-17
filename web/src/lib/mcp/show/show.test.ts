import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveShow, showParams } from "@/lib/mcp/show/show";

function card(id: string, status: string, title: string, actions: string[]) {
  return { id, kind: "proposal", status, severity: "medium", title, summary: `${title}.`, actions };
}

test("a cards block shows the open cards that ask for the person, and names the rest", async () => {
  const calls: { id: string; params: unknown }[] = [];
  const cards = [
    card("c1", "open", "Retry refund_payment on 502", ["accept", "reject", "defer"]),
    card("c2", "resolved", "Lower the search_kb timeout", ["ack"]),
    card("c3", "open", "Alert on error rate above 5%", ["accept", "reject", "defer"]),
    card("c4", "open", "Pin the eval baseline", ["accept", "reject"]),
    card("c5", "open", "Add a cost widget", ["accept", "reject"]),
  ];
  const shown = await resolveShow(
    showParams.parse({ blocks: [{ kind: "cards", limit: 2 }] }),
    async (id, params) => {
      calls.push({ id, params });
      return { ok: true, data: { count: cards.length, cards } } as never;
    },
    "p1",
  );
  assert.deepEqual(calls, [{ id: "list_agent_cards", params: {} }]);
  const [block] = shown.blocks;
  assert.equal(block.kind, "cards");
  if (block.kind !== "cards") return;
  assert.deepEqual(
    block.cards.map((shownCard) => shownCard.id),
    ["c1", "c3"],
  );
  assert.equal(block.more, 2);
  assert.equal(block.href, "/project/p1");
  assert.match(
    shown.lines[0],
    /4 cards need the person: Retry refund_payment on 502; Alert on error rate above 5%; and 2 more\./,
  );
});

test("a cards block with nothing open says so", async () => {
  const shown = await resolveShow(
    showParams.parse({ blocks: [{ kind: "cards" }] }),
    async () =>
      ({ ok: true, data: { count: 1, cards: [card("c2", "resolved", "Done", ["ack"])] } }) as never,
    "p1",
  );
  const [block] = shown.blocks;
  assert.equal(block.kind === "cards" && block.cards.length, 0);
  assert.match(shown.lines[0], /No card needs the person now\./);
});
