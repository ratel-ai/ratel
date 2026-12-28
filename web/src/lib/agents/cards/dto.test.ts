import assert from "node:assert/strict";
import { test } from "node:test";
import type { FixCardVisual } from "@/lib/views/fix-requests/card-visual";
import { cardDtos } from "./dto";
import type { CardView } from "./list";

const AT = new Date("2026-12-16T00:00:00Z");

const card = (id: string, visual: CardView["visual"]): CardView =>
  ({
    id,
    projectId: "p",
    kind: "proposal",
    status: "open",
    outcome: null,
    severity: "medium",
    title: id,
    summary: "",
    why: null,
    evidence: [],
    visual,
    action: null,
    threadId: "t",
    findings: 1,
    resolvedBy: null,
    resolvedVia: null,
    resolvedAt: null,
    resolvedByName: null,
    feedback: null,
    failure: null,
    myState: null,
    actions: [],
    links: [],
    origin: null,
    createdAt: AT,
    updatedAt: AT,
  }) as unknown as CardView;

const FACE = { fixId: "prompt:p1" } as FixCardVisual;

test("a card that links a fix carries its face; every other card has none", async () => {
  const seen: string[][] = [];
  const dtos = await cardDtos(
    "p",
    [
      card("a", [{ type: "fix", fixId: "prompt:p1" }]),
      card("b", [{ type: "traces", traceIds: [] }]),
    ],
    async (_projectId, cards) => {
      seen.push(cards.map((one) => one.id));
      return new Map([["prompt:p1", FACE]]);
    },
  );
  assert.deepEqual(seen, [["a", "b"]]);
  assert.equal(dtos[0]?.fix, FACE);
  assert.equal(dtos[1]?.fix, null);
});

test("a fix with no face leaves the card as it was", async () => {
  const [dto] = await cardDtos(
    "p",
    [card("a", [{ type: "fix", fixId: "issue:gone" }])],
    async () => new Map(),
  );
  assert.equal(dto?.fix, null);
  assert.equal(dto?.title, "a");
});
