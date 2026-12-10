import assert from "node:assert/strict";
import { test } from "node:test";
import type { Card } from "@/lib/agents/cards/types";
import { overviewRunOf } from "./run";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const cardOf = (id: string, over: Partial<Card> = {}) =>
  ({
    id,
    projectId: PROJECT,
    kind: "proposal",
    status: "open",
    privateTo: null,
    title: `Card ${id.slice(0, 1)}`,
    summary: "s",
    why: null,
    action: { operationId: "change_alert", params: {} },
    ...over,
  }) as Card;
const cards = new Map([
  [A, cardOf(A)],
  [B, cardOf(B, { privateTo: "user_1", kind: "notification", action: null })],
  [C, cardOf(C, { status: "resolved" })],
]);
const store = { getCard: async (_p: string, id: string) => cards.get(id) ?? null };
const thread = { projectId: PROJECT, privateTo: "user_1" };

test("no Overview ask: nothing to add", async () => {
  assert.equal(await overviewRunOf(undefined, thread, store), null);
});

test("the cards still open and seen by the member, with who sees each, a cap and the prompt", async () => {
  const run = await overviewRunOf({ cards: [A, B, C] }, thread, store);
  assert.ok(run);
  assert.deepEqual(
    [...run.replaceable],
    [
      [A, null],
      [B, "user_1"],
    ],
  );
  assert.equal(run.maxCards, 3);
  assert.equal(run.layout, true, "an ask may change the member's own Overview");
  assert.match(run.prompt, /Card a/);
  assert.doesNotMatch(run.prompt, /Card c/);
});

test("an edit makes one card, and may replace only its card", async () => {
  const run = await overviewRunOf({ cards: [A, B], replace: A }, thread, store);
  assert.ok(run);
  assert.deepEqual([...run.replaceable], [[A, null]]);
  assert.equal(run.maxCards, 1);
  assert.equal(run.layout, false, "an edit is about its card only");
  assert.match(run.prompt, /asked to edit this card/);
});

test("a card another member keeps private is never in view", async () => {
  const run = await overviewRunOf({ cards: [B] }, { ...thread, privateTo: "user_2" }, store);
  assert.deepEqual([...(run?.replaceable ?? [])], []);
});

test("an edit of a card closed meanwhile stays an edit: one card that says so, no layout, nothing replaced", async () => {
  const run = await overviewRunOf({ cards: [A, C], replace: C }, thread, store);
  assert.ok(run);
  assert.deepEqual([...run.replaceable], []);
  assert.equal(run.maxCards, 1);
  assert.equal(run.layout, false);
  assert.match(run.prompt, /no longer open/);
  assert.doesNotMatch(run.prompt, /An ask on the Overview/);
});
