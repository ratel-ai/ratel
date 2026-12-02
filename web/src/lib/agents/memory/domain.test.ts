import assert from "node:assert/strict";
import { test } from "node:test";
import { cardFeedbackItem } from "./domain";

const card = {
  id: "c1",
  projectId: "p1",
  organizationId: "o1",
  title: "Add a refunds scorer",
  dedupeKey: "scorer:refunds",
  action: { operationId: "change_scorer", params: {} },
};
const now = new Date("2026-11-30T10:00:00Z");

test("a reject's feedback that ends with a full stop keeps one full stop", () => {
  const item = cardFeedbackItem({
    card,
    signal: "reject",
    actor: { id: "ana", name: "Ana" },
    feedback: "We score refunds by hand.",
    now,
  });
  assert.equal(
    item.content,
    'Ana rejected the card "Add a refunds scorer" (change_scorer): We score refunds by hand. Do not propose it again unless the facts change.',
  );
});

test("a reject's feedback that ends with a question or an exclamation mark keeps it", () => {
  const item = cardFeedbackItem({
    card,
    signal: "reject",
    actor: { id: "ana", name: "Ana" },
    feedback: "Why would we score refunds?",
    now,
  });
  assert.match(item.content, /score refunds\? Do not propose/);
});
