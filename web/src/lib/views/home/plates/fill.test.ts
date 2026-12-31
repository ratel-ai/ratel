import assert from "node:assert/strict";
import { test } from "node:test";
import { PAPERS } from "@ratel/design-system/paper";
import type { RingCase } from "../pictures/ring";
import { plateOf, printPlate } from ".";
import { changedBetween, changedUnder, filledAt } from "./fill";
import type { PlateState, Region } from "./plate";

const CARD = { width: 408, height: 580, place: "card", words: { top: 54, bottom: 212 } } as const;

test("the fill starts at none, never goes back, and all is full after 1.6 s at most", () => {
  for (const fills of [1, 6, 90]) {
    const states = Array.from({ length: 1601 }, (_, time) => filledAt(fills, time));
    assert.equal(states[0], 0);
    assert.equal(states.at(-1), fills);
    states.forEach((state, time) => {
      assert.ok(state >= (states[time - 1] ?? 0));
    });
  }
});

test("each mark that the fix fills is drawn again on its way, also when it is a share of the cases", () => {
  for (const count of [10, 80, 150]) {
    const cases = Array.from(
      { length: count },
      (_, i): RingCase => (i < count / 2 ? "fixed" : "pass"),
    );
    const plate = plateOf(
      { kind: "ring", cases, passed: count, fixed: cases.filter((one) => one === "fixed").length },
      CARD,
    );
    const places = new Set<string>();
    for (let time = 0; time < 1600; time += 16) {
      const [from, to] = [filledAt(plate.fills, time), filledAt(plate.fills, time + 16)];
      for (const { x, y } of changedBetween(plate, from, to)) places.add(`${x} ${y}`);
    }
    assert.equal(places.size, plate.fills);
  }
});

test("a pointer that moves while the moons fill leaves the picture of the last state", () => {
  const cases = Array.from({ length: 20 }, (_, i): RingCase => (i < 6 ? "fixed" : "pass"));
  const plate = plateOf({ kind: "ring", cases, passed: 20, fixed: 6 }, CARD);
  const shown = canvas();
  const draw = (state: PlateState, region?: Region) =>
    printPlate(shown.context, plate, PAPERS.indigo, state, 1, region);
  // The time of each move: on a moon that is full, one that fills, one that comes later, and away.
  const moves = new Map([
    [160, 12],
    [560, 0],
    [720, 1],
    [880, 5],
    [1200, null],
    [1360, 3],
  ]);
  let state: PlateState = { filled: 0, pointed: null };
  draw(state);
  for (let time = 0; time <= 1600; time += 80) {
    const last = state;
    state = { ...last, filled: filledAt(plate.fills, time) };
    for (const region of changedBetween(plate, last.filled, state.filled)) draw(state, region);
    const pointed = moves.get(time);
    if (pointed === undefined) continue;
    const from = state.pointed;
    state = { ...state, pointed };
    for (const region of changedUnder(plate, from, pointed)) draw(state, region);
    const whole = canvas();
    printPlate(whole.context, plate, PAPERS.indigo, state, 1);
    assert.ok(difference(shown.data, whole.data) <= 2, `after the move at ${time} ms`);
  }
});

/** A canvas of the size of the card that keeps its pixels, with the two calls that a print needs. */
function canvas() {
  const { width, height } = CARD;
  const data = new Uint8ClampedArray(width * height * 4);
  const context = {
    canvas: { width, height },
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    }),
    putImageData: (image: ImageData, x: number, y: number) => {
      for (let row = 0; row < image.height; row++) {
        const line = image.data.subarray(row * image.width * 4, (row + 1) * image.width * 4);
        data.set(line, ((y + row) * width + x) * 4);
      }
    },
  };
  return { data, context: context as unknown as CanvasRenderingContext2D };
}

/** The largest difference of the ink of one pixel. */
function difference(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let most = 0;
  for (let i = 3; i < a.length; i += 4) {
    most = Math.max(most, Math.abs((a[i] as number) - (b[i] as number)));
  }
  return most;
}
