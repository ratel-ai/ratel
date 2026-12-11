import assert from "node:assert/strict";
import { test } from "node:test";
import { type InViewCard, overviewPrompt } from "./prompt";

const scorer: InViewCard = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  kind: "proposal",
  title: "Alert on refund failures",
  summary: "Refunds fail 12% of the time this week.",
  why: null,
  action: { operationId: "change_alert", params: { threshold: 0.1 } },
};
const note: InViewCard = {
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  kind: "notification",
  title: "Search got slower",
  summary: "p95 went from 1.2 s to 2.0 s.",
  why: null,
  action: null,
};

test("an edit of a card: the card whole, and one card that replaces it", () => {
  const prompt = overviewPrompt({ cards: [scorer, note], replace: scorer.id });
  assert.match(prompt, /asked to edit this card/);
  assert.match(prompt, /"operationId":"change_alert"/);
  assert.match(prompt, new RegExp(`supersedes: \\["${scorer.id}"\\]`));
  assert.doesNotMatch(prompt, /Search got slower/, "the other cards are not its business");
});

test("an ask on the Overview: the cards in view by id and title, cards back instead of an answer", () => {
  const prompt = overviewPrompt({ cards: [scorer, note] });
  assert.match(
    prompt,
    /aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa · proposal · Alert on refund failures/,
  );
  assert.match(prompt, /bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb · notification · Search got slower/);
  assert.match(prompt, /at most 3 cards/);
  assert.doesNotMatch(prompt, /"operationId"/, "only titles: whole cards cost tokens");
  assert.match(prompt, /change_my_overview/, "it rearranges the member's Overview itself");
  assert.match(prompt, /Undo/);
});

test("an edit of a card does not touch the layout", () => {
  assert.doesNotMatch(
    overviewPrompt({ cards: [scorer], replace: scorer.id }),
    /change_my_overview/,
  );
});

test("nothing in view says so", () => {
  assert.match(overviewPrompt({ cards: [] }), /no cards in view/);
});

test("a replace of a card not in view is no edit: it reads as an ask", () => {
  assert.doesNotMatch(
    overviewPrompt({ cards: [note], replace: scorer.id }),
    /asked to edit this card/,
  );
});
