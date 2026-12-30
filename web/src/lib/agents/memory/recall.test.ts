import assert from "node:assert/strict";
import { test } from "node:test";
import { cardFeedbackItem, memoryPromptBlock } from "./domain";
import { selectRelevant } from "./recall";
import type { MemoryItem } from "./types";

const NOW = new Date("2026-11-30T10:00:00Z");

function item(id: string, content: string, confidence = 0.7): MemoryItem {
  return {
    id,
    projectId: "p",
    organizationId: "o",
    scope: "project",
    userId: null,
    kind: "fact",
    content,
    source: "user",
    sourceId: null,
    sourceThreadId: null,
    findingKey: null,
    signal: null,
    cardType: null,
    confidence,
    authorId: "ana",
    authorName: "Ana",
    expiresAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

test("a few items all go in, the most confident first", async () => {
  const items = [item("a", "Errors matter.", 0.3), item("b", "Refunds are scored by hand.", 0.9)];
  assert.deepEqual(
    (await selectRelevant(items, "anything", 8)).map((i) => i.id),
    ["b", "a"],
  );
});

test("with more items than the limit, the Ratel SDK search keeps only the relevant ones", async () => {
  const items = [
    item("refunds", "Refund answers are scored by hand by the support team."),
    item("latency", "The p95 latency budget of the checkout agent is 4 seconds."),
    item("lang", "Answers to Ana are in Italian."),
    item("cost", "The monthly model budget is 500 dollars."),
  ];
  const picked = await selectRelevant(items, "should we add a scorer for refund answers?", 2);
  assert.equal(picked[0]?.id, "refunds");
  assert.ok(picked.length <= 2);
  assert.ok(!picked.some((i) => i.id === "latency" || i.id === "cost"));
});

test("the prompt block names each item with its id and source", () => {
  const block = memoryPromptBlock([item("m1", "Refunds are scored by hand.")]);
  assert.match(
    block,
    /\[memory:m1\] \(project, fact, from user, confidence 0\.7\) Refunds are scored by hand\./,
  );
  assert.equal(memoryPromptBlock([]), "");
});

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
