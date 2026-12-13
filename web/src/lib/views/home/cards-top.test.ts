import assert from "node:assert/strict";
import { test } from "node:test";
import { cardsHeadline, cycleSteps } from "@/lib/views/home/cards-top";
import { NO_VALUE } from "@/lib/views/home/overview-model";

test("the headline counts the cards that wait, in card words", () => {
  assert.deepEqual(cardsHeadline({ waiting: 3, window: 7 }), {
    title: "3 cards wait for you",
    line: "Ratel read the last 7 days and left these for you.",
  });
  assert.equal(cardsHeadline({ waiting: 1, window: 30 }).title, "1 card waits for you");
  assert.equal(
    cardsHeadline({ waiting: 1, window: 30 }).line,
    "Ratel read the last 30 days and left this for you.",
  );
});

test("with no card the headline does not claim that cards wait", () => {
  const { title, line } = cardsHeadline({ waiting: 0, window: 7 });
  assert.equal(title, "No cards wait for you");
  assert.equal(line, "Ratel read the last 7 days. Nothing needs a decision now.");
});

test("the cycle row: Runs read, Problems found, Waiting for you, Shipped, in that order", () => {
  const steps = cycleSteps({ runsRead: 12_400, problemsFound: 7, waiting: 3, shipped: 1 });
  assert.deepEqual(
    steps.map((step) => [step.key, step.label, step.value]),
    [
      ["runs", "Runs read", "12.4K"],
      ["problems", "Problems found", "7"],
      ["waiting", "Waiting for you", "3"],
      ["shipped", "Shipped", "1"],
    ],
  );
});

test("a number that could not be read shows as a dash, never as zero", () => {
  const steps = cycleSteps({ runsRead: null, problemsFound: null, waiting: 0, shipped: null });
  assert.deepEqual(
    steps.map((step) => step.value),
    [NO_VALUE, NO_VALUE, "0", NO_VALUE],
  );
});

test("no word in the headline or the cycle row says fix", () => {
  const words = [
    ...Object.values(cardsHeadline({ waiting: 2, window: 7 })),
    ...Object.values(cardsHeadline({ waiting: 0, window: 7 })),
    ...cycleSteps({ runsRead: 1, problemsFound: 1, waiting: 1, shipped: 1 }).map((s) => s.label),
  ].join(" ");
  assert.doesNotMatch(words, /\bfix/i);
});
