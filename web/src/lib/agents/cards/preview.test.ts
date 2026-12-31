import assert from "node:assert/strict";
import { test } from "node:test";
import type { CardPreviewInput } from "@/lib/contracts/card-preview";
import { cardFace } from "@/lib/views/home/card-buttons";
import { PREVIEW_CARD_ID, previewCard } from "./preview";

const AT = "2026-12-13T10:00:00.000Z";

const input = (over: Partial<CardPreviewInput> = {}): CardPreviewInput => ({
  kind: "proposal",
  severity: "high",
  title: "Refund answers got slower",
  summary: "The p95 doubled.",
  why: "Members wait.",
  evidence: [{ label: "p95", value: "8 s" }],
  action: { operationId: "create_agent_routine", params: { name: "Check" } },
  ...over,
});

test("a proposal preview is an open card of the agent, with the member's actions and no origin", () => {
  const card = previewCard(input(), "p1", AT);
  assert.equal(card.id, PREVIEW_CARD_ID);
  assert.equal(card.status, "open");
  assert.equal(card.origin, null);
  assert.equal(card.resolution, null);
  assert.equal(card.createdAt, AT);
  assert.equal(card.why, "Members wait.");
  assert.deepEqual(card.evidence, [{ label: "p95", value: "8 s" }]);
  assert.deepEqual(card.action, {
    operationId: "create_agent_routine",
    params: { name: "Check" },
  });
  assert.deepEqual(card.actions, ["accept", "reject", "skip", "defer"]);
  assert.equal(cardFace(card).primary?.label, "Create routine");
});

test("a notification preview has Ok and no action, also when one is given", () => {
  const card = previewCard(input({ kind: "notification", why: "" }), "p1", AT);
  assert.equal(card.action, null);
  assert.equal(card.why, null);
  assert.deepEqual(card.actions, ["ack", "skip", "defer"]);
  assert.equal(cardFace(card).primary?.label, "Ok");
});

test("the preview keeps only the visual items that the card can draw", () => {
  const card = previewCard(
    input({
      visual: [
        { type: "traces", traceIds: ["t1"] },
        { type: "picture" },
        { type: "eval", evalId: "e1" },
        { type: "traces", traceIds: [] },
        "nope",
      ],
    }),
    "p1",
    AT,
  );
  assert.deepEqual(card.visual, [
    { type: "traces", traceIds: ["t1"] },
    { type: "eval", evalId: "e1" },
  ]);
  assert.equal(previewCard(input({ visual: "x" }), "p1", AT).visual, null);
});
