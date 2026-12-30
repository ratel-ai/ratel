import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { DeckTable, type Move } from "@/components/console/agent/deck/table";

/**
 * The movement of the deck on a small page of its own, with a clock that the test moves. A card at
 * rest in its place has no style: `deck.css` places it by its depth. So "all lie still" is one check.
 */

class Part extends EventTarget {
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  flags = new Set<string>();
  parentElement: Part | null = null;
  seats: Part[] = [];
  parts = new Map<string, Part>();
  offsetLeft = 0;
  offsetTop = 0;
  offsetWidth = 408;
  offsetHeight = 580;
  querySelector(selector: string): Part | null {
    if (selector.includes("[data-seat]")) return this.seats[0] ?? null;
    const part = this.parts.get(selector) ?? new Part();
    this.parts.set(selector, part);
    return part;
  }
  querySelectorAll = () => this.seats;
  closest = (selector: string) => (selector === "[data-seat]" ? this : null);
  contains = () => false;
  toggleAttribute = (name: string, on: boolean) =>
    on ? this.flags.add(name) : this.flags.delete(name);
  removeAttribute(name: string) {
    if (name === "style") this.style = {};
  }
  getBoundingClientRect = () => ({ left: 0, top: 0, width: 1136, height: 580 });
  animate = () => ({ finished: Promise.resolve(), cancel() {} });
}

const html = new Part();
const page = Object.assign(new EventTarget(), {
  matchMedia: () => ({ matches: isCalm }),
  getSelection: () => null,
  setTimeout: (run: () => void) => setTimeout(run),
  innerWidth: 1440,
});
let isCalm = false;
let frames = new Map<number, (time: number) => void>();
let lastFrame = 0;
let now = 0;
const fakes: Record<string, unknown> = {
  Element: Part,
  window: page,
  document: { documentElement: html, activeElement: null },
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  requestAnimationFrame: (run: (time: number) => void) => {
    frames.set(++lastFrame, run);
    return lastFrame;
  },
  cancelAnimationFrame: (frame: number) => frames.delete(frame),
};
const real = new Map<string, PropertyDescriptor | undefined>();

before(() => {
  for (const [name, value] of Object.entries(fakes)) {
    real.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
});
after(() => {
  for (const [name, was] of real) {
    if (was) Object.defineProperty(globalThis, name, was);
    else Reflect.deleteProperty(globalThis, name);
  }
});
const made: DeckTable[] = [];
beforeEach(() => {
  for (const table of made.splice(0)) table.dispose();
  frames = new Map();
  isCalm = false;
  html.dataset = {};
});

test("after any moves, however fast, each card lies in the place of its order", () => {
  let seed = 11;
  const random = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  for (let round = 0; round < 60; round++) {
    const deck = open("ABCDE".slice(0, 2 + Math.floor(random() * 4)));
    for (let step = 0; step < 6; step++) {
      const { order } = deck;
      if (random() < 0.6) deck.sync([...order.slice(1), order[0] as string], { kind: "next" });
      else deck.sync([order.at(-1) as string, ...order.slice(0, -1)], { kind: "back" });
      run(random() * 420);
    }
    run(5000);
    deck.checkRest();
    deck.table.dispose();
  }
});

test("Undo while the card still leaves brings it back in full", async () => {
  const deck = open("AB");
  deck.table.keep("A");
  deck.sync(["B"]);
  const gone = deck.table.throwOut("A").then(() => deck.table.giveBack("A"));
  run(300);
  deck.sync(["A", "B"], { kind: "drop" });
  run(400);
  assert.notEqual(deck.seat("A").style.visibility, "hidden");
  run(5000);
  await gone;
  run(50);
  deck.checkRest();
});

test("Undo in the spread, after the card left, shows the card", async () => {
  const deck = open("ABC");
  deck.table.keep("A");
  deck.sync(["B", "C"]);
  const gone = deck.table.throwOut("A").then(() => deck.table.giveBack("A"));
  run(100);
  deck.table.spread();
  deck.sync(["A", "B", "C"], { kind: "drop" });
  run(5000);
  await gone;
  run(4000);
  assert.notEqual(deck.seat("A").style.visibility, "hidden");
  deck.table.gather();
  run(5000);
  deck.checkRest();
});

test("a page that goes away in the middle ends each wait, and comes back at rest", async () => {
  const deck = open("AB");
  deck.table.keep("A");
  deck.sync(["B"]);
  const [left, waited] = [deck.table.leave("A", null), deck.table.wait(300)];
  deck.sync(["B"], { kind: "next" });
  run(120);
  deck.table.dispose();
  await Promise.all([left, waited, deck.table.wait(50), deck.table.throwOut("A")]);
  for (const id of "AB") {
    assert.deepEqual([deck.seat(id).style, "aloft" in deck.seat(id).dataset], [{}, false]);
  }
  assert.ok(!deck.room.flags.has("data-air"));
  assert.equal(frames.size, 0);
});

test("the last card that is put off leaves the page, and does not come back over it", () => {
  const deck = open("A");
  deck.table.keep("A");
  deck.sync([]);
  void deck.table.putOff("A");
  let last = 0;
  for (let time = 0; time < 500; time += 50) {
    run(50);
    const x = Number(/translate3d\(([-\d.]+)px/.exec(deck.seat("A").style.transform ?? "")?.[1]);
    assert.ok(x > last, `${x} after ${last}`);
    last = x;
  }
});

test("a card that waits for its answer goes under the pile when a person goes back", () => {
  const deck = open("ABC");
  deck.table.keep("A");
  run(500);
  deck.sync(["C", "A", "B"], { kind: "back" });
  run(5000);
  deck.checkRest();
});

test("with reduced motion a turned card keeps its back when the list changes", () => {
  isCalm = true;
  const deck = open("ABC");
  deck.table.turn("A", true);
  const back = () => "over" in (deck.seat("A").querySelector(".deck-card-body") as Part).dataset;
  assert.ok(back());
  deck.leave("C");
  run(100);
  assert.ok(back());
  deck.table.turn("A", false);
  run(100);
  assert.ok(!back());
  deck.checkRest();
});

test("with reduced motion each change is there at once, and a card that stood up lies flat again", () => {
  isCalm = true;
  const deck = open("ABC");
  deck.sync(["B", "C", "A"], { kind: "next" });
  deck.checkRest();
  deck.table.spread();
  deck.table.hold(1);
  deck.table.gather();
  deck.table.turn("B", true);
  deck.table.turn("B", false);
  run(100);
  deck.checkRest();
});

test("a list that changes under the spread closes the gap, and a refused decision keeps it open", () => {
  const [deck, three] = [open("ABCD"), open("ACD")];
  for (const { table } of [deck, three]) table.spread();
  run(4000);
  deck.leave("B");
  run(4000);
  const places = (one: typeof deck) =>
    ["A", "C", "D"].map((id) => [one.seat(id).style.transform, one.seat(id).style.zIndex]);
  assert.deepEqual(places(deck), places(three));
  deck.table.keep("A");
  deck.table.giveBack("A");
  run(4000);
  assert.deepEqual(places(deck), places(three));
  deck.table.gather();
  run(5000);
  deck.checkRest();
});

test("the front card goes under a help card and comes back, and it lies still in both places", () => {
  const deck = open("ABC");
  const at = () => Number(/translate3d\((.+?)px/.exec(deck.seat("A").style.transform ?? "")?.[1]);
  for (const covered of [true, false]) {
    deck.table.cover(covered);
    run(60);
    assert.ok(at() > 0 && at() < 7, "it is on its way");
    run(5000);
    deck.checkRest();
  }
});

test("a card that is drawn anew with no change of the list goes on from where it was, and moves", () => {
  const deck = open("AB");
  deck.table.cover(true);
  run(60);
  const old = deck.seat("A");
  const way = old.style.transform;
  deck.redraw("A");
  run(17);
  assert.notEqual(deck.seat("A"), old);
  assert.notEqual(way, undefined);
  assert.ok(deck.seat("A").style.transform, "it is still on its way");
  run(5000);
  deck.checkRest();
  deck.table.cover(false);
  deck.drag(60, false);
  assert.ok(deck.seat("A").style.transform, "the card on the page follows the hand");
  deck.redraw("A");
  assert.ok(!("cardDrag" in html.dataset));
  run(5000);
  deck.checkRest();
});

test("a drag ends when its card leaves the list, and it leaves no trace on the page", () => {
  const deck = open("ABC");
  deck.drag(60, false);
  assert.ok("cardDrag" in html.dataset);
  deck.leave("A");
  deck.drop(60);
  run(5000);
  assert.ok(!("cardDrag" in html.dataset));
  assert.ok(!deck.room.flags.has("data-air"));
  assert.deepEqual(deck.sent, []);
  deck.checkRest();
});

test("a long drag sends the card, a short one brings it back, and only its own click is swallowed", async () => {
  const deck = open("AB");
  deck.drag(40, true);
  run(5000);
  assert.deepEqual(deck.sent, []);
  deck.checkRest();
  deck.drag(240, true);
  assert.equal(deck.sent.length, 1);
  assert.equal(deck.click(1), false);
  deck.drag(240, true);
  assert.equal(deck.click(0), true, "a key presses at once");
  await new Promise((resolve) => setTimeout(resolve, 1));
  assert.equal(deck.click(1), true, "a later press is not the end of the drag");
});

test("a drag whose release was lost ends with the next move of the mouse", () => {
  const deck = open("AB");
  deck.drag(200, false);
  deck.move(260, 0);
  assert.ok(!("cardDrag" in html.dataset));
  run(5000);
  assert.deepEqual(deck.sent, []);
  deck.checkRest();
});

function open(ids: string) {
  const [room, root] = [new Part(), new Part()];
  root.parentElement = room;
  root.seats = [...ids].map((id) => Object.assign(new Part(), { dataset: { seat: id } }));
  const sent: unknown[] = [];
  const table = new DeckTable(root as unknown as HTMLElement, {
    onSend: (side) => sent.push(side),
    onHold() {},
    onSettled() {},
  });
  made.push(table);
  const seat = (id: string) => root.seats.find(({ dataset }) => dataset.seat === id) as Part;
  const pointer = (type: string, x: number, to: EventTarget, target?: Part, buttons = 1) => {
    const event = new Event(type, { cancelable: true });
    const at = { pointerId: 1, button: 0, pointerType: "mouse", buttons, clientX: x, clientY: 100 };
    Object.assign(event, at);
    if (target) Object.defineProperty(event, "target", { value: target });
    to.dispatchEvent(event);
  };
  const deck = {
    table,
    room,
    sent,
    seat,
    order: [...ids],
    sync(order: string[], move?: Move) {
      deck.order = order;
      table.sync(order, move);
    },
    /** The list and the page let a card go. */
    leave(id: string) {
      root.seats = root.seats.filter((one) => one !== seat(id));
      deck.sync(deck.order.filter((one) => one !== id));
    },
    /** The page draws a card again, and the list stays as it is. */
    redraw(id: string) {
      const part = Object.assign(new Part(), { dataset: { seat: id } });
      root.seats = root.seats.map((one) => (one === seat(id) ? part : one));
      table.adopt();
    },
    drag(by: number, ends: boolean) {
      pointer("pointerdown", 100, root, seat(deck.order[0] as string));
      for (let i = 1; i <= 10; i++) {
        pointer("pointermove", 100 + (by * i) / 10, page);
        run(17);
      }
      // The hand holds the card still, so only the way counts.
      run(400);
      if (ends) deck.drop(by);
    },
    move: (x: number, buttons: number) => pointer("pointermove", x, page, undefined, buttons),
    drop: (by: number) => pointer("pointerup", 100 + by, page),
    /** True when the press goes through. */
    click(detail: number) {
      const event = Object.assign(new Event("click", { cancelable: true }), {});
      Object.defineProperty(event, "detail", { value: detail });
      return root.dispatchEvent(event);
    },
    checkRest() {
      for (const id of deck.order) assert.deepEqual(seat(id).style, {}, `${id} of ${deck.order}`);
      assert.ok(!room.flags.has("data-air"));
    },
  };
  table.sync(deck.order);
  return deck;
}

/** Moves the clock, frame by frame, and stops where nothing asks for a frame any more. */
function run(ms: number): void {
  for (const end = now + ms; now < end; now += 1000 / 60) {
    const due = frames;
    frames = new Map();
    for (const frame of due.values()) frame(now);
  }
}
