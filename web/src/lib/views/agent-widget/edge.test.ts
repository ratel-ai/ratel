import assert from "node:assert/strict";
import { test } from "node:test";
import { edgeLook, edgeRises, hideHint, tuckedKey } from "./edge";

test("the edge is quiet with nothing waiting, and the accent with a count while cards wait", () => {
  assert.deepEqual(edgeLook({ cards: 0, modKey: "⌘" }), {
    tone: "quiet",
    count: null,
    say: null,
    label: "Show the agent (⌘E)",
  });
  assert.deepEqual(edgeLook({ cards: 1, modKey: "Ctrl+" }), {
    tone: "accent",
    count: "1",
    say: "1 card waits",
    label: "Show the agent, 1 card waits (Ctrl+E)",
  });
  assert.deepEqual(edgeLook({ cards: 12, modKey: "⌘" }), {
    tone: "accent",
    count: "9+",
    say: "12 cards wait",
    label: "Show the agent, 12 cards wait (⌘E)",
  });
});

test("the edge names no key until the page knows the platform", () => {
  assert.equal(edgeLook({ cards: 0, modKey: null }).label, "Show the agent");
});

test("the edge rises once for each new card that lands while the widget is tucked away", () => {
  const was = (cards: number, tucked = true, loaded = true) => ({ cards, tucked, loaded });
  assert.equal(edgeRises(was(1), was(2)), true);
  assert.equal(edgeRises(was(2), was(2)), false);
  assert.equal(edgeRises(was(2), was(1)), false);
  // A card that lands while the pill shows is the pill's, and the edge just hid with its cards.
  assert.equal(edgeRises(was(1, false), was(2)), false);
  assert.equal(edgeRises(was(1), was(2, false)), false);
  // The first read of the cards after a reload is no new card.
  assert.equal(edgeRises(was(0, true, false), was(3)), false);
});

test("the first-hide hint names the key, or the tap on a touch screen", () => {
  assert.deepEqual(hideHint({ touch: false, modKey: "⌘" }), {
    before: "Press",
    key: "⌘E",
    after: "to show it again",
  });
  assert.deepEqual(hideHint({ touch: false, modKey: "Ctrl+" }).key, "Ctrl+E");
  assert.deepEqual(hideHint({ touch: true, modKey: "⌘" }), {
    before: "Tap the line to show it again",
    key: null,
    after: "",
  });
});

test("the tucked state is kept per member, and one key for all their projects", () => {
  assert.equal(tuckedKey("u1"), "ratel:agent:tucked:u1");
  assert.notEqual(tuckedKey("u1"), tuckedKey("u2"));
  assert.equal(tuckedKey(null), null);
});
