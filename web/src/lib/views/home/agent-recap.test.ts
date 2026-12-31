import assert from "node:assert/strict";
import { test } from "node:test";
import { pileWords } from "./agent-recap";

const words = (over: Partial<Parameters<typeof pileWords>[0]> = {}) =>
  pileWords({ waiting: 3, cards: 3, working: 0, done: 0, doneCapped: false, ...over });

test("the header counts the cards for the member, and one card reads as one", () => {
  assert.equal(words().title, "3 cards for you");
  assert.equal(words({ waiting: 1, cards: 1 }).title, "1 card for you");
});

test("Ratel's own offer is not counted, and alone it names itself", () => {
  assert.equal(words({ waiting: 1, cards: 2 }).title, "1 card for you");
  assert.equal(words({ waiting: 0, cards: 1 }).title, "A suggestion for you");
});

test("no card is all quiet", () => {
  assert.equal(words({ waiting: 0, cards: 0 }).title, "All quiet");
});

test("what the agent works on, then what it finished; a note at zero is left out", () => {
  assert.deepEqual(words({ working: 1, done: 4 }).notes, ["1 in progress", "4 done this week"]);
  assert.deepEqual(words().notes, []);
});

test("a list of finished cards cut at its limit says at least", () => {
  assert.deepEqual(words({ done: 5, doneCapped: true }).notes, ["5+ done this week"]);
});
