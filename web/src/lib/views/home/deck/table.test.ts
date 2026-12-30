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
  matchMedia: () => ({ matches: false }),
  getSelection: () => null,
  setTimeout: (run: () => void) => setTimeout(run),
  innerWidth: 1440,
});
let frames: ((time: number) => void)[] = [];
let now = 0;
const fakes: Record<string, unknown> = {
  Element: Part,
  window: page,
  document: { documentElement: html, activeElement: null },
  ResizeObserver: class {
    observe() {}
    disconnect() {}
  },
  requestAnimationFrame: (run: (time: number) => void) => frames.push(run),
  cancelAnimationFrame: () => {},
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
  frames = [];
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
  const pointer = (type: string, x: number, to: EventTarget, target?: Part) => {
    const event = new Event(type, { cancelable: true });
    const at = { pointerId: 1, button: 0, pointerType: "mouse", clientX: x, clientY: 100 };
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
    frames = [];
    for (const frame of due) frame(now);
  }
}
