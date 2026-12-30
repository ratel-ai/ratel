import assert from "node:assert/strict";
import { test } from "node:test";
import type { NeedsYouSetup } from "@/lib/views/home/needs-you";
import { inDeck } from "./in-deck";
import {
  fanOf,
  isSent,
  nearestOf,
  PILE_SHOWN,
  placeOf,
  SPREAD_MOST,
  seatOf,
  wayOut,
} from "./places";
import { FEEL, spring } from "./spring";

const run = (fps: number, seconds: number) => {
  const one = spring(0, FEEL.card).to(100);
  for (let frame = 0; frame < fps * seconds; frame += 1) one.step(1 / fps);
  return one;
};

test("a spring is at the same place at each frame rate, and rests on its target", () => {
  for (const seconds of [0.1, 0.25, 0.5]) {
    const at = run(60, seconds).value;
    assert.ok(Math.abs(run(20, seconds).value - at) < 0.01);
    assert.ok(Math.abs(run(120, seconds).value - at) < 0.01);
  }
  const rested = run(60, 3);
  assert.equal(rested.value, 100);
  assert.equal(rested.resting, true);
  assert.equal(rested.step(1 / 60), false);
});

test("a spring that gets a new target on its way keeps its speed", () => {
  const one = run(60, 0.1);
  const speed = one.velocity;
  one.to(-50);
  assert.equal(one.velocity, speed);
  one.step(1 / 240);
  assert.ok(one.value > run(60, 0.1).value);
});

test("the front card lies straight, and a card further back than the pile lies on its last place", () => {
  assert.deepEqual(placeOf(0, 1), { x: 0, y: 0, turn: 0, shade: 0 });
  assert.deepEqual(placeOf(9, 1), placeOf(4, 1));
  assert.equal(placeOf(2, 0.5).x, placeOf(2, 1).x / 2);
  assert.equal(placeOf(2, 0.5).turn, placeOf(2, 1).turn);
});

test("a card further back than the pile hides under it, but not in the spread or in the air", () => {
  const free = { spread: false, aloft: false };
  assert.deepEqual(seatOf(0, free), { depth: 0, under: false });
  for (const at of [PILE_SHOWN, SPREAD_MOST - 1]) {
    assert.deepEqual(seatOf(at, free), { depth: PILE_SHOWN - 1, under: true });
    assert.equal(seatOf(at, { ...free, spread: true }).under, false);
    assert.equal(seatOf(at, { ...free, aloft: true }).under, false);
  }
  // A card that the list let go lies over the pile.
  assert.deepEqual(seatOf(-1, free), { depth: 0, under: false });
});

test("a spread of any count stays in its box, in the order of the cards", () => {
  for (const wide of [640, 900, 1136, 1600]) {
    for (let count = 2; count <= SPREAD_MOST; count += 1) {
      const slot = { w: 408, h: 580 };
      const fan = fanOf(count, slot, { x: 0, y: 0, w: wide, h: 580 });
      const places = Array.from({ length: count }, (_, index) => fan.place(index, null));
      for (const [index, { x, turn, size }] of places.entries()) {
        const angle = (Math.abs(turn) * Math.PI) / 180;
        const half = ((slot.w * Math.cos(angle) + slot.h * Math.sin(angle)) * size) / 2;
        assert.ok(x - half >= -1 && x + half <= wide + 1, `${count} cards in ${wide} px`);
        if (index > 0) assert.ok(x > (places[index - 1]?.x ?? 0));
      }
    }
  }
});

test("the card that stands up is larger, higher and straighter, and the others make room", () => {
  const fan = fanOf(5, { w: 408, h: 580 }, { x: 0, y: 0, w: 1136, h: 580 });
  const [rest, up] = [fan.place(1, null), fan.place(1, 1)];
  assert.ok(up.size > rest.size && up.y < rest.y && Math.abs(up.turn) < Math.abs(rest.turn));
  assert.ok(fan.place(2, 1).x > fan.place(2, null).x);
  assert.ok(fan.place(0, 1).x < fan.place(0, null).x);
});

test("the pointer takes the nearest card, and no card outside the spread", () => {
  const fan = fanOf(5, { w: 408, h: 580 }, { x: 0, y: 0, w: 1136, h: 580 });
  for (let index = 0; index < 5; index += 1) {
    const { x, y } = fan.place(index, null);
    assert.equal(nearestOf(fan, { x, y }, null), index);
  }
  assert.equal(nearestOf(fan, { x: 568, y: -200 }, 2), null);
  // Just over the border of two cards, the one that stands stays.
  const border = (fan.place(1, null).x + fan.place(2, null).x) / 2;
  const y = fan.place(1, null).y;
  assert.equal(nearestOf(fan, { x: border + 4, y }, 1), 1);
  assert.equal(nearestOf(fan, { x: border + 4, y }, null), 2);
});

test("a long drag or a fast flick sends the card away, a short one does not", () => {
  assert.equal(isSent({ x: 160, y: 0 }, { x: 0, y: 0 }), true);
  assert.equal(isSent({ x: 60, y: 0 }, { x: 800, y: 0 }), true);
  assert.equal(isSent({ x: 60, y: 0 }, { x: 100, y: 0 }), false);
  // A shake of the hand is fast and goes nowhere.
  assert.equal(isSent({ x: 10, y: 0 }, { x: 900, y: 0 }), false);
});

test("a card that goes out clears the pile in each direction", () => {
  const slot = { w: 408, h: 580 };
  for (let degrees = 0; degrees < 360; degrees += 15) {
    const angle = (degrees * Math.PI) / 180;
    const { x, y } = wayOut({ x: Math.cos(angle), y: Math.sin(angle) }, slot);
    assert.ok(Math.abs(x) >= slot.w || Math.abs(y) >= slot.h);
  }
});

test("the deck is there with its look and a card, also one of the setup; without the look never", () => {
  const [agent, setup] = [{ setup: null }, { setup: {} as NeedsYouSetup }];
  assert.equal(inDeck("deck", [setup, agent]), true);
  assert.equal(inDeck("deck", [setup]), true);
  assert.equal(inDeck("deck", []), false);
  assert.equal(inDeck("plain", [setup, agent]), false);
});
