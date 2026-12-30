import {
  type Fan,
  fanOf,
  isSent,
  nearestOf,
  type Place,
  type Point,
  placeOf,
  type Size,
  SPREAD_MOST,
  scaleOf,
  swingOf,
  wayOut,
} from "@/lib/views/home/deck/places";
import { FEEL, type Feel, type Spring, spring } from "@/lib/views/home/deck/spring";
import { dropSeal, SEAL_AT } from "./seal";

/**
 * The movement of the deck. It writes to the style of the cards, never to the state of React: the
 * component says the new order, and this brings each card there from where it is now. A new movement
 * can start before the last one ends. The loop stops when nothing moves, and a card that lies in its
 * place in the pile gives its style back to `deck.css`, which has the same places.
 */

/** The distance of the eye, in px. Nearer than this, the perspective looks like a toy. */
const EYE = 1700;
/** How far a lifted card comes to the eye, in px. */
const RISE = 96;
/** The most that a card turns toward the mouse, in degrees. */
const LEAN = 4;
/** A card of the spread leans back, as it lies on a table. */
const LYING = 13;

/** The levels of a card on the pile and in the air. */
const ON_PILE = 20;
const IN_AIR = 60;

/** The time that a card needs to clear the pile before it goes under it, in ms. */
const CLEAR = 250;
/** A hidden page comes back after a long time: the movement goes on, it does not jump. In seconds. */
const LONGEST_STEP = 0.048;
/** A press is a drag after this many px. */
const DRAG_START = 6;
/** A card of the pile comes out this far under the pointer, in px. */
const PEEK = 10;
/** With reduced motion a change is a fade of this time, in ms. */
const FADE = 150;

/** What a drag never starts on: the controls of the card and its text fields. */
const CONTROLS =
  "button, a, input, textarea, select, summary, label, [role='button'], [contenteditable]";

/** The right side is free: the evidence can lie under a card for a moment. */
const NEXT_SIDE: Point = { x: 1, y: -0.06 };
const BACK_SIDE: Point = { x: 1, y: -0.04 };

export type Move =
  | { kind: "next"; side?: Point }
  | { kind: "back" }
  /** A card that is new here comes from the side. */
  | { kind: "drop" }
  | { kind: "still" };

type Listeners = {
  /** A throw sent the front card to a side. */
  onSend: (side: Point) => void;
  /** A card of the spread stands up, or none. */
  onHold: (index: number | null) => void;
  /** A card under the pile that nobody sees lies still. */
  onSettled: (id: string) => void;
};

/** A way of its own. `kept`: the card only waits over the pile. `done`: the flight is over. */
type Flight = { kept: boolean; done?: () => void };
/** What a flight can do: land, and look if it still goes on. A new flight ends the one before it. */
type Way = { land: () => void; isOn: () => boolean };

type Held = {
  pointer: number;
  seat: Seat;
  from: Point;
  hand: Point;
  last: Point;
  grip: Point;
  speed: Point;
  dragging: boolean;
};

export class DeckTable {
  private readonly root: HTMLElement;
  private readonly on: Listeners;
  private readonly seats = new Map<string, Seat>();
  private order: string[] = [];
  private slot: Size = { w: 408, h: 580 };
  private fan: { places: Fan; up: number | null } | null = null;
  /** The cards on a way of their own: the pile does not place them. */
  private readonly flights = new Map<Seat, Flight>();
  /** A help card that is not in the order lies on the front card. */
  private covered = false;
  private held: Held | null = null;
  private dragged = false;
  private near: Seat | null = null;
  /** `ends`: somebody waits for it, so it also runs when the page goes away. */
  private timers: { at: number; run: () => void; ends?: boolean }[] = [];
  private isGone = false;
  private time = 0;
  private frame = 0;
  private stamp: number | null = null;
  private readonly sizes: ResizeObserver;
  private readonly stop = new AbortController();

  constructor(root: HTMLElement, on: Listeners) {
    this.root = root;
    this.on = on;
    const { signal } = this.stop;
    root.addEventListener("pointerdown", (event) => this.press(event), { signal });
    root.addEventListener("pointermove", (event) => this.point(event), { signal });
    root.addEventListener("pointerleave", () => this.leaveAlone(), { signal });
    // A drag ends on a click: it must not press what it ended on.
    root.addEventListener("click", (event) => this.swallow(event), { signal, capture: true });
    window.addEventListener("pointermove", (event) => this.drag(event), { signal });
    window.addEventListener("pointerup", (event) => this.release(event), { signal });
    window.addEventListener("pointercancel", (event) => this.release(event), { signal });
    this.sizes = new ResizeObserver(() => this.resized());
    this.sizes.observe(root);
  }

  /** The page goes away, or Next hides it and shows it again later: all is at rest, and nobody waits. */
  dispose(): void {
    this.isGone = true;
    this.stop.abort();
    this.sizes.disconnect();
    cancelAnimationFrame(this.frame);
    this.endHold();
    for (const seat of [...this.flights.keys()]) this.cancel(seat);
    for (const seat of this.seats.values()) seat.clear();
    for (const { ends, run } of this.timers.splice(0)) if (ends) run();
  }

  /**
   * Follows the cards that the component draws now. `order` is the pile from its front; a seat that
   * is not in it is on its way out. The first call moves nothing: the page shows the pile already.
   */
  sync(order: readonly string[], move: Move = { kind: "still" }): void {
    const first = this.seats.size === 0;
    const found = new Set<string>();
    this.measure();
    for (const [id, element] of this.drawn()) {
      found.add(id);
      const known = this.seats.get(id);
      if (known) {
        this.renew(known, element);
        continue;
      }
      const seat = new Seat(id, element, this.slot);
      this.seats.set(id, seat);
      const depth = order.indexOf(id);
      seat.stand(this.place(move.kind === "back" && depth === 0 ? order.length : depth));
    }
    for (const [id, seat] of this.seats) {
      if (found.has(id)) continue;
      this.cancel(seat);
      if (this.near === seat) this.near = null;
      this.seats.delete(id);
    }
    const before = this.order;
    this.order = [...order];
    // The card in the hand left the list, or another one came to the front.
    if (this.held && this.held.seat.id !== order[0]) this.endHold();
    // A card that waits for its answer waits in the pile, once another one is in front.
    for (const [seat, { kept }] of this.flights) {
      if (kept && order.indexOf(seat.id) > 0) this.cancel(seat);
    }
    if (first || (before.join() === this.order.join() && move.kind === "still")) return;
    if (this.fan) this.spreadAgain(before[this.fan.up ?? -1]);
    else if (calm()) this.fade();
    else if (move.kind === "next" && before[0]) this.sendUnder(before[0], move.side ?? NEXT_SIDE);
    else if (move.kind === "back") this.bringBack();
    else if (move.kind === "drop") this.drop();
    else this.arrange();
  }

  /** The page drew a card again, such as a setup card whose data came, and the list is the same. */
  adopt(): void {
    let isNew = false;
    for (const [id, element] of this.drawn()) {
      const known = this.seats.get(id);
      if (known) isNew = this.renew(known, element) || isNew;
    }
    if (!isNew) return;
    if (this.fan) this.layAll();
    else if (calm()) this.fade();
    else this.arrange();
  }

  private drawn(): [string, HTMLElement][] {
    const all = this.root.querySelectorAll<HTMLElement>(":scope > [data-seat]");
    return [...all].map((element) => [element.dataset.seat as string, element]);
  }

  /** True when the card has a new element. It goes on from where the last one was. */
  private renew(old: Seat, element: HTMLElement): boolean {
    if (old.element === element) return false;
    this.cancel(old);
    if (this.near === old) this.near = null;
    if (this.held?.seat === old) this.endHold();
    const seat = new Seat(old.id, element, this.slot);
    seat.stand(old.where);
    this.seats.set(old.id, seat);
    return true;
  }

  /* A decision ------------------------------------------------------------------------------- */

  /** The seal falls on the card, and the card gives way under it. */
  async seal(id: string, seal: HTMLElement): Promise<void> {
    const seat = this.seats.get(id);
    if (!seat || this.isGone) return;
    this.cancel(seat);
    seat.ignore();
    seat.stack(IN_AIR);
    const { w, h } = this.slot;
    await dropSeal(seal, { on: seat.body, slot: this.slot, still: calm() });
    if (calm() || this.isGone) return;
    seat.hit({ x: w * SEAL_AT.x, y: h * SEAL_AT.y }, this.slot);
    this.jolt(seat, 1.3);
    this.wake();
  }

  /** A help card lies on the front card, or was taken away: the front card goes under it, or comes back. */
  cover(covered: boolean): void {
    if (this.covered === covered) return;
    this.covered = covered;
    if (this.fan) return;
    if (calm()) this.fade();
    else this.arrange();
  }

  /** Stays over the pile while the server answers, also when the list has let it go. */
  keep(id: string): void {
    const seat = this.seats.get(id);
    if (!seat || this.flights.has(seat)) return;
    this.flights.set(seat, { kept: true });
    seat.stack(IN_AIR);
  }

  /** A kept card that stays after all: it is a card of the pile again. */
  giveBack(id: string): void {
    const seat = this.seats.get(id);
    if (!seat || this.flights.get(seat)?.kept === false) return;
    this.cancel(seat);
    if (!this.order.includes(id)) return;
    seat.show();
    if (this.fan) this.layAll();
    else this.arrange();
  }

  /** The card gets small and flies to a place of the page, such as the count of the done cards. */
  async leave(id: string, to: DOMRect | null): Promise<void> {
    const seat = this.seats.get(id);
    if (!seat || calm()) return;
    const box = this.home();
    const spot = to
      ? { x: to.left + to.width / 2 - box.x, y: to.top + to.height / 2 - box.y }
      : { x: 0, y: -this.slot.h };
    await this.fly(seat, ({ land, isOn }) => {
      seat.ignore();
      seat.stack(IN_AIR + 1);
      seat.raise(0.9, { response: 0.26, damping: 1 });
      this.after(110, () => {
        if (!isOn()) return;
        // It goes up faster than it goes to the side, so its way is an arc.
        seat.springs.y.to(spot.y, { response: 0.46, damping: 0.96 });
        seat.springs.x.to(spot.x, { response: 0.62, damping: 0.96 });
        seat.springs.size.to(0.032, { response: 0.54, damping: 1 });
        seat.springs.turn.to(-12, { response: 0.6, damping: 0.9 });
      });
      this.after(520, () => {
        if (!isOn()) return;
        seat.hide();
        land();
      });
    });
  }

  /** The card leaves for good: it flies over the edge of the window. */
  async throwOut(id: string): Promise<void> {
    const seat = this.seats.get(id);
    if (!seat || calm()) return;
    await this.fly(seat, ({ land, isOn }) => {
      seat.ignore();
      seat.stack(IN_AIR + 1);
      seat.raise(1, { response: 0.3, damping: 0.9 });
      seat.springs.x.to(window.innerWidth, { response: 0.95, damping: 1 });
      seat.springs.y.to(-this.slot.h * 0.55, { response: 0.8, damping: 1 });
      seat.springs.turn.to(28, { response: 0.9, damping: 1 });
      this.after(560, () => {
        if (!isOn()) return;
        seat.hide();
        land();
      });
    });
  }

  /** The card goes out and under the pile, as the next one does, and is not there any more. */
  async putOff(id: string): Promise<void> {
    // Under no pile: it goes over the edge.
    if (this.order.length === 0) return this.throwOut(id);
    const seat = this.seats.get(id);
    if (!seat || calm()) return;
    await this.fly(seat, (way) => {
      this.under(seat, NEXT_SIDE, () => this.order.length, way);
    });
    await this.wait(260);
  }

  /** Turns a card over, or back. The side that nobody sees takes no focus. */
  turn(id: string, over: boolean): void {
    const seat = this.seats.get(id);
    if (!seat || seat.over === over || this.isGone) return;
    seat.over = over;
    seat.ignore();
    if (calm()) {
      seat.springs.over.set(over ? 180 : 0);
      seat.draw();
      fadeIn(seat.element);
      this.wake();
      return;
    }
    seat.springs.over.to(over ? 180 : 0, { response: 0.8, damping: 0.76 });
    // It comes up to have the room to turn, then it goes down again.
    seat.raise(0.85, { response: 0.32, damping: 0.9 });
    this.after(300, () => seat.raise(0, FEEL.land));
    this.wake();
  }

  /* The spread ------------------------------------------------------------------------------- */

  /** The cards lie side by side on an arc. */
  spread(): void {
    this.leaveAlone();
    this.measure();
    this.fan = { places: this.fanNow(), up: null };
    const { middle } = this.fan.places;
    this.order.slice(0, SPREAD_MOST).forEach((id, index) => {
      const seat = this.seats.get(id);
      if (!seat) return;
      this.cancel(seat);
      if (calm()) this.lay(index);
      else this.after(Math.abs(index - middle) * 26, () => this.lay(index));
    });
    if (calm()) this.jump();
    this.wake();
  }

  /** The spread closes: each card goes to its place in the pile. */
  gather(): void {
    if (!this.fan) return;
    this.fan = null;
    if (calm()) this.fade();
    else this.arrange();
  }

  /** One card of the spread stands up, or none. */
  hold(index: number | null): void {
    const { fan } = this;
    if (!fan || fan.up === index) return;
    if (fan.up !== null) this.seats.get(this.order[fan.up] as string)?.ignore();
    fan.up = index;
    this.on.onHold(index);
    this.layAll();
  }

  /** The list changed under the spread. `up` is the card that stood up. */
  private spreadAgain(up: string | undefined): void {
    if (!this.fan) return;
    const index = up === undefined ? -1 : this.order.indexOf(up);
    this.fan = { places: this.fanNow(), up: index < 0 ? null : index };
    this.on.onHold(this.fan.up);
    this.layAll();
  }

  private layAll(): void {
    for (const index of this.order.slice(0, SPREAD_MOST).keys()) this.lay(index);
    if (calm()) this.jump();
    this.wake();
  }

  private lay(index: number): void {
    const { fan } = this;
    const seat = this.seats.get(this.order[index] as string);
    if (!fan || !seat || this.flights.has(seat)) return;
    const up = fan.up === index;
    seat.go(
      fan.places.place(index, fan.up),
      up ? { response: 0.4, damping: 0.74 } : { response: 0.52, damping: 0.86 },
    );
    seat.raise(up ? 0.9 : 0.06, { response: 0.4, damping: 0.9 });
    if (!up) {
      seat.springs.nod.to(LYING, FEEL.card);
      seat.springs.lean.to(0);
      seat.springs.light.to(0);
    }
    seat.stack(ON_PILE + (up ? this.order.length : index));
  }

  private fanNow(): Fan {
    const table = this.root.getBoundingClientRect();
    const home = this.home();
    const { w, h } = this.slot;
    const box = { x: table.left - home.x, y: -h / 2 + 10, w: table.width, h };
    return fanOf(Math.min(SPREAD_MOST, this.order.length), { w, h }, box);
  }

  /* The pile --------------------------------------------------------------------------------- */

  private place(depth: number): Place {
    return placeOf(Math.max(0, depth), scaleOf(this.slot));
  }

  /** How deep the card at this place of the order lies: a covered front card is the second one. */
  private depthAt(index: number): number {
    return index === 0 && this.covered ? 1 : index;
  }

  private get front(): Seat | undefined {
    return this.seats.get(this.order[0] ?? "");
  }

  /** Each card that does not fly finds its new place. */
  private arrange(feel: Feel = FEEL.card): void {
    this.order.forEach((id, index) => {
      const depth = this.depthAt(index);
      const seat = this.seats.get(id);
      if (!seat || this.flights.has(seat)) return;
      seat.go(this.place(depth), feel);
      seat.raise(0);
      seat.ignore();
      seat.stack(ON_PILE - depth);
    });
    this.wake();
  }

  /** The front card goes out to a side, then under the pile. */
  private sendUnder(id: string, side: Point): void {
    const seat = this.seats.get(id);
    if (!seat) {
      this.arrange();
      return;
    }
    void this.fly(seat, (way) => {
      this.under(seat, side, () => this.order.indexOf(id), way);
    });
    // The next card comes up a little later, as if the last one had held it down.
    this.after(70, () => {
      if (this.fan) return;
      this.arrange();
      this.front?.raise(0.22, { response: 0.26, damping: 0.8 });
      this.after(160, () => !this.fan && this.front?.raise(0, FEEL.land));
    });
  }

  private under(seat: Seat, side: Point, depthOf: () => number, { land, isOn }: Way): void {
    const out = wayOut(side, this.slot);
    seat.ignore();
    seat.stack(IN_AIR);
    seat.raise(1, { response: 0.3, damping: 0.9 });
    seat.go({ ...out, turn: side.x >= 0 ? 7 : -7, shade: 0 }, FEEL.throw);
    this.after(CLEAR, () => {
      if (!isOn()) return;
      const depth = depthOf();
      // The person went on, and it is this card's turn again: it comes back over the pile.
      if (depth === 0) return this.comeOver(seat, { land, isOn });
      seat.stack(ON_PILE - depth);
      seat.raise(0, { response: 0.4, damping: 1 });
      seat.go(this.place(depth), { response: 0.5, damping: 0.92 });
      land();
    });
  }

  /** The new front card comes out from under the pile and lands on it. */
  private bringBack(): void {
    const seat = this.front;
    if (!seat) return;
    const out = wayOut(BACK_SIDE, this.slot);
    void this.fly(seat, (way) => {
      seat.stack(ON_PILE - this.order.length);
      seat.raise(0.25, { response: 0.3, damping: 1 });
      seat.go({ ...out, turn: 6, shade: 0 }, FEEL.throw);
      this.after(CLEAR, () => way.isOn() && this.comeOver(seat, way));
    });
    this.arrange();
  }

  /** The card is clear of the pile: it goes over it and lands. */
  private comeOver(seat: Seat, { land, isOn }: Way): void {
    seat.stack(IN_AIR);
    seat.raise(1, { response: 0.26, damping: 1 });
    seat.go(this.place(0), { response: 0.5, damping: 0.86 });
    this.after(200, () => {
      if (!isOn()) return;
      land();
      this.lands(seat);
    });
  }

  /** The new front card comes from the side and lands on the pile. */
  private drop(): void {
    const seat = this.front;
    if (!seat) return;
    const { w, h } = this.slot;
    seat.stand({ x: w * 1.5, y: -h * 0.5, turn: 24, shade: 0 });
    seat.springs.lift.set(1);
    void this.fly(seat, ({ land, isOn }) => {
      seat.stack(IN_AIR);
      seat.go(this.place(0), { response: 0.62, damping: 0.86 });
      this.after(270, () => isOn() && seat.raise(0, FEEL.land));
      this.after(380, () => {
        if (!isOn()) return;
        land();
        this.lands(seat);
      });
    });
    this.arrange();
  }

  /** A flight ends on the pile: at the front, or where the card is now if the order changed. */
  private lands(seat: Seat): void {
    if (this.fan) return;
    const depth = this.order.indexOf(seat.id);
    seat.raise(0, FEEL.land);
    seat.go(this.place(depth), { response: 0.5, damping: 0.86 });
    seat.stack(ON_PILE - Math.max(0, depth));
    this.jolt(seat);
  }

  /** The cards under a card that lands feel it. */
  private jolt(from: Seat, force = 1): void {
    this.order.forEach((id, depth) => {
      const seat = this.seats.get(id);
      if (!seat || seat === from || depth === 0 || this.flights.has(seat)) return;
      seat.springs.turn.push((depth % 2 ? 1 : -1) * 16 * force);
      seat.springs.y.push(26 * force);
    });
  }

  /** Runs one flight. It ends when `start` lands the card, or when something else takes the card. */
  private fly(seat: Seat, start: (way: Way) => void): Promise<void> {
    if (this.isGone) return Promise.resolve();
    this.cancel(seat);
    seat.show();
    return new Promise((done) => {
      const flight: Flight = { kept: false, done };
      this.flights.set(seat, flight);
      seat.element.dataset.aloft = "";
      this.lifted();
      const isOn = () => this.flights.get(seat) === flight;
      start({ isOn, land: () => isOn() && this.cancel(seat) });
      this.wake();
    });
  }

  private cancel(seat: Seat): void {
    const flight = this.flights.get(seat);
    if (!flight) return;
    this.flights.delete(seat);
    delete seat.element.dataset.aloft;
    this.lifted();
    flight.done?.();
  }

  /** The deck goes over the page while a card is in the air. */
  private lifted(): void {
    const aloft = [...this.flights.keys()].some((seat) => "aloft" in seat.element.dataset);
    this.root.parentElement?.toggleAttribute("data-air", aloft || Boolean(this.held?.dragging));
  }

  /* The hand --------------------------------------------------------------------------------- */

  private seatOf(target: EventTarget | null): Seat | null {
    const element = target instanceof Element ? target.closest<HTMLElement>("[data-seat]") : null;
    return this.seats.get(element?.dataset.seat ?? "") ?? null;
  }

  /** A point of the window, from the corner of a card. */
  private local(seat: Seat, at: Point): Point {
    const home = this.home();
    return {
      x: at.x - home.x - seat.springs.x.value + this.slot.w / 2,
      y: at.y - home.y - seat.springs.y.value + this.slot.h / 2,
    };
  }

  /** The mouse goes over a card: the front one turns toward it, and one behind comes out a little. */
  private point(event: PointerEvent): void {
    if (this.held?.dragging || event.pointerType !== "mouse") return;
    if (this.fan) {
      this.browse(event);
      return;
    }
    if (calm()) return;
    const seat = this.seatOf(event.target);
    if (this.near !== seat) {
      this.near?.ignore();
      this.peek(this.near, false);
      this.peek(seat, true);
      this.near = seat;
    }
    if (seat && seat === this.front && !seat.over && !this.flights.has(seat)) {
      seat.attend(this.local(seat, { x: event.clientX, y: event.clientY }), this.slot);
    }
    this.wake();
  }

  private browse(event: PointerEvent): void {
    if (!this.fan) return;
    const home = this.home();
    const at = { x: event.clientX - home.x, y: event.clientY - home.y };
    this.hold(nearestOf(this.fan.places, at, this.fan.up));
    const seat = this.fan.up === null ? null : this.seats.get(this.order[this.fan.up] as string);
    if (!calm()) seat?.attend(this.local(seat, { x: event.clientX, y: event.clientY }), this.slot);
    this.wake();
  }

  private leaveAlone(): void {
    if (this.fan) {
      this.hold(null);
      return;
    }
    this.near?.ignore();
    this.peek(this.near, false);
    this.near = null;
    this.wake();
  }

  /** A card of the pile comes out a little: it says that a click brings it to the front. */
  private peek(seat: Seat | null, out: boolean): void {
    const depth = seat ? this.order.indexOf(seat.id) : -1;
    if (!seat || depth < 1 || this.flights.has(seat)) return;
    const place = this.place(depth);
    const side = Math.sign(place.turn) * PEEK * scaleOf(this.slot);
    seat.go(out ? { ...place, x: place.x + side, turn: place.turn * 1.2, shade: 0 } : place);
  }

  private press(event: PointerEvent): void {
    this.dragged = false;
    const target = event.target;
    if (
      event.button !== 0 ||
      event.ctrlKey ||
      this.fan ||
      this.held ||
      !(target instanceof Element)
    )
      return;
    // A menu of the card is drawn elsewhere, and its events do not come here.
    if (target.closest(CONTROLS)) return;
    const seat = this.seatOf(target);
    if (!seat || seat !== this.front || this.order.length < 2 || calm()) return;
    const hand = { x: event.clientX, y: event.clientY };
    const at = this.local(seat, hand);
    this.held = {
      pointer: event.pointerId,
      seat,
      from: hand,
      hand,
      last: hand,
      grip: { x: at.x - this.slot.w / 2, y: at.y - this.slot.h / 2 },
      speed: { x: 0, y: 0 },
      dragging: false,
    };
  }

  private drag(event: PointerEvent): void {
    const { held } = this;
    if (!held || event.pointerId !== held.pointer) return;
    // Something else took the release, such as a menu of the browser.
    if (event.buttons === 0) {
      this.release(event);
      return;
    }
    held.hand = { x: event.clientX, y: event.clientY };
    if (held.dragging) return;
    if (Math.hypot(held.hand.x - held.from.x, held.hand.y - held.from.y) < DRAG_START) return;
    held.dragging = true;
    held.last = held.hand;
    this.dragged = true;
    this.cancel(held.seat);
    held.seat.ignore();
    held.seat.stack(IN_AIR);
    held.seat.raise(0.8, { response: 0.28, damping: 0.8 });
    // A drag selects nothing on the page, from its start to its end.
    document.documentElement.dataset.cardDrag = "";
    window.getSelection()?.removeAllRanges();
    this.lifted();
    this.wake();
  }

  /** One frame of a drag: the card hangs from the hand and swings behind it. */
  private hang(seconds: number): void {
    const { held } = this;
    if (!held?.dragging || seconds <= 0) return;
    const { seat, grip, hand, last, speed } = held;
    const blend = 1 - Math.exp(-seconds * 22);
    speed.x += ((hand.x - last.x) / seconds - speed.x) * blend;
    speed.y += ((hand.y - last.y) / seconds - speed.y) * blend;
    held.last = hand;
    seat.springs.turn.to(swingOf(grip, speed), { response: 0.42, damping: 0.62 });
    const angle = (seat.springs.turn.value * Math.PI) / 180;
    const home = this.home();
    // The point under the hand stays under the hand: the middle goes around it.
    const near = { response: 0.09, damping: 1 };
    seat.springs.x.to(
      hand.x - home.x - (grip.x * Math.cos(angle) - grip.y * Math.sin(angle)),
      near,
    );
    seat.springs.y.to(
      hand.y - home.y - (grip.x * Math.sin(angle) + grip.y * Math.cos(angle)),
      near,
    );
    this.hint(Math.min(1, Math.hypot(hand.x - held.from.x, hand.y - held.from.y) / 260));
  }

  /** The card under a dragged one begins to come up: it shows what the release will do. */
  private hint(gone: number): void {
    const next = this.seats.get(this.order[1] ?? "");
    if (!next || this.flights.has(next)) return;
    const from = this.place(1);
    const left = 1 - gone * 0.7;
    next.go({
      x: from.x * left,
      y: from.y * left,
      turn: from.turn * left,
      shade: from.shade * left,
    });
  }

  private release(event: PointerEvent): void {
    const { held } = this;
    if (!held || event.pointerId !== held.pointer) return;
    this.endHold();
    if (!held.dragging) return;
    // The click of this release comes in the same task, and only that one is swallowed.
    window.setTimeout(() => {
      this.dragged = false;
    });
    const { seat, speed } = held;
    const way = { x: held.hand.x - held.from.x, y: held.hand.y - held.from.y };
    if (event.type === "pointerup" && isSent(way, speed)) {
      seat.springs.x.velocity = speed.x * 0.6;
      seat.springs.y.velocity = speed.y * 0.6;
      this.on.onSend({ x: way.x + speed.x * 0.16, y: way.y + speed.y * 0.16 });
    } else {
      seat.go(this.place(0), { response: 0.5, damping: 0.62 });
      seat.raise(0, FEEL.land);
      this.after(180, () => {
        if (this.front === seat && !this.held && !this.flights.has(seat)) seat.stack(ON_PILE);
      });
      this.hint(0);
    }
    this.lifted();
    this.wake();
  }

  private endHold(): void {
    this.held = null;
    delete document.documentElement.dataset.cardDrag;
    this.lifted();
  }

  private swallow(event: MouseEvent): void {
    // A key makes a click with no detail.
    if (!this.dragged || event.detail === 0) return;
    this.dragged = false;
    event.preventDefault();
    event.stopPropagation();
  }

  /* The clock -------------------------------------------------------------------------------- */

  wait(ms: number): Promise<void> {
    if (this.isGone) return Promise.resolve();
    return new Promise((run) => {
      this.timers.push({ at: this.time + ms / 1000, run, ends: true });
      this.wake();
    });
  }

  private after(ms: number, run: () => void): void {
    this.timers.push({ at: this.time + ms / 1000, run });
    this.wake();
  }

  private wake(): void {
    if (this.frame === 0 && !this.isGone) this.frame = requestAnimationFrame(this.step);
  }

  private readonly step = (stamp: number): void => {
    const seconds = Math.min(LONGEST_STEP, (stamp - (this.stamp ?? stamp - 1000 / 60)) / 1000);
    this.stamp = stamp;
    this.time += seconds;
    const due = this.timers.filter((timer) => timer.at <= this.time);
    this.timers = this.timers.filter((timer) => timer.at > this.time);
    for (const timer of due.sort((a, b) => a.at - b.at)) timer.run();
    this.hang(seconds);
    let moves = this.timers.length > 0 || Boolean(this.held?.dragging);
    for (const seat of this.seats.values()) {
      if (seat.step(seconds)) moves = true;
      else this.rest(seat);
    }
    if (moves) {
      this.frame = requestAnimationFrame(this.step);
      return;
    }
    this.frame = 0;
    this.stamp = null;
  };

  /** A card that lies in its place takes its style from `deck.css` again. */
  private rest(seat: Seat): void {
    if (seat.isClear || this.fan || this.flights.has(seat) || seat.over || this.held?.seat === seat)
      return;
    const depth = this.order.indexOf(seat.id);
    if (depth < 0 || !seat.liesAt(this.place(this.depthAt(depth)))) return;
    seat.clear();
    this.on.onSettled(seat.id);
  }

  /* The place on the page --------------------------------------------------------------------- */

  /** The middle of the front place, in the window. */
  private home(): Point {
    const table = this.root.getBoundingClientRect();
    const seat = this.root.querySelector<HTMLElement>(":scope > [data-seat]");
    return {
      x: table.left + (seat?.offsetLeft ?? 0) + this.slot.w / 2,
      y: table.top + (seat?.offsetTop ?? 0) + this.slot.h / 2,
    };
  }

  private measure(): void {
    const seat = this.root.querySelector<HTMLElement>(":scope > [data-seat]");
    if (seat?.offsetWidth) this.slot = { w: seat.offsetWidth, h: seat.offsetHeight };
  }

  private resized(): void {
    this.measure();
    if (this.fan) {
      this.fan.places = this.fanNow();
      this.layAll();
    } else {
      this.order.forEach((id, depth) => {
        const seat = this.seats.get(id);
        if (seat && !this.flights.has(seat) && !seat.isClear)
          seat.go(this.place(this.depthAt(depth)));
      });
    }
    this.wake();
  }

  /** Reduced motion: each card is in its place at once, and the front one fades in over the pile. */
  private fade(): void {
    this.order.forEach((id, depth) => {
      const seat = this.seats.get(id);
      if (!seat) return;
      this.cancel(seat);
      seat.stand(this.place(this.depthAt(depth)));
      seat.lie();
      seat.clear();
      if (seat.over) seat.draw();
      this.on.onSettled(id);
    });
    if (this.front) fadeIn(this.front.element);
  }

  private jump(): void {
    for (const seat of this.seats.values()) seat.jump();
  }
}

/** One card: how it stands, and the styles for it. */
class Seat {
  readonly id: string;
  readonly element: HTMLElement;
  readonly body: HTMLElement;
  private readonly parts: Record<"shadow" | "contact" | "wide" | "dim" | "sheen", HTMLElement>;
  readonly springs = {
    x: spring(0),
    y: spring(0),
    turn: spring(0),
    size: spring(1),
    lift: spring(0),
    lean: spring(0, FEEL.tilt),
    nod: spring(0, FEEL.tilt),
    over: spring(0),
    shade: spring(0, FEEL.fade),
    light: spring(0, FEEL.tilt),
  } satisfies Record<string, Spring>;
  /** The back is up, or on its way. */
  over = false;
  isClear = true;
  private lamp: Point = { x: 0, y: 0 };
  private slot: Size;

  constructor(id: string, element: HTMLElement, slot: Size) {
    this.id = id;
    this.element = element;
    this.slot = slot;
    const part = (name: string) => element.querySelector(`.deck-card-${name}`) as HTMLElement;
    this.body = part("body");
    this.parts = {
      shadow: part("shadow"),
      contact: part("contact"),
      wide: part("wide"),
      dim: part("dim"),
      sheen: part("sheen"),
    };
  }

  go({ x, y, turn, size = 1, shade }: Place, feel: Feel = FEEL.card): void {
    this.springs.x.to(x, feel);
    this.springs.y.to(y, feel);
    this.springs.turn.to(turn, feel);
    this.springs.size.to(size, feel);
    this.springs.shade.to(shade);
  }

  get where(): Place {
    const { x, y, turn, size, shade } = this.springs;
    return { x: x.value, y: y.value, turn: turn.value, size: size.value, shade: shade.value };
  }

  stand({ x, y, turn, size = 1, shade }: Place): void {
    this.springs.x.set(x);
    this.springs.y.set(y);
    this.springs.turn.set(turn);
    this.springs.size.set(size);
    this.springs.shade.set(shade);
  }

  /** Flat, with no light. */
  lie(): void {
    for (const part of ["lift", "lean", "nod", "light"] as const) this.springs[part].set(0);
  }

  raise(lift: number, feel: Feel = FEEL.card): void {
    this.springs.lift.to(lift, feel);
  }

  /** Turns toward a point of the card, with a light on the paper there. */
  attend(at: Point, slot: Size): void {
    this.slot = slot;
    this.springs.lean.to((at.x / slot.w - 0.5) * 2 * LEAN, FEEL.tilt);
    this.springs.nod.to((0.5 - at.y / slot.h) * 2 * LEAN, FEEL.tilt);
    this.springs.light.to(1, FEEL.tilt);
    this.lamp = at;
  }

  ignore(): void {
    this.springs.lean.to(0, FEEL.tilt);
    this.springs.nod.to(0, FEEL.tilt);
    this.springs.light.to(0, FEEL.tilt);
  }

  /** The card gives way at a point, and shakes. */
  hit(at: Point, slot: Size): void {
    this.slot = slot;
    this.springs.nod.to(0, FEEL.hit).push((0.5 - at.y / slot.h) * -260);
    this.springs.lean.to(0, FEEL.hit).push((at.x / slot.w - 0.5) * 260);
    this.springs.size.to(1, FEEL.hit).push(-1.1);
    this.springs.light.set(1.6).to(0, FEEL.slow);
    this.lamp = at;
  }

  stack(level: number): void {
    this.isClear = false;
    this.element.style.zIndex = String(level);
  }

  show(): void {
    this.element.style.visibility = "";
  }

  hide(): void {
    this.element.style.visibility = "hidden";
  }

  jump(): void {
    for (const one of Object.values(this.springs)) one.set(one.target);
    this.draw();
  }

  /** One frame. True while the card moves. */
  step(seconds: number): boolean {
    let moves = false;
    for (const one of Object.values(this.springs)) moves = one.step(seconds) || moves;
    if (moves) this.draw();
    else if (!this.isClear) delete this.element.dataset.moving;
    return moves;
  }

  liesAt(place: Place): boolean {
    const { x, y, turn, size, shade, ...rest } = this.springs;
    return (
      x.value === place.x &&
      y.value === place.y &&
      turn.value === place.turn &&
      size.value === 1 &&
      shade.value === place.shade &&
      Object.values(rest).every((one) => one.value === 0)
    );
  }

  clear(): void {
    if (this.isClear) return;
    this.isClear = true;
    delete this.element.dataset.moving;
    delete this.body.dataset.over;
    for (const part of [this.element, this.body, ...Object.values(this.parts)]) {
      part.removeAttribute("style");
    }
  }

  draw(): void {
    this.isClear = false;
    const { x, y, turn, size, lift, lean, nod, over, shade, light } = this.springs;
    this.element.dataset.moving = "";
    this.element.style.transform = `translate3d(${x.value.toFixed(2)}px, ${y.value.toFixed(2)}px, 0)`;
    this.body.style.transform =
      `perspective(${EYE}px) translateZ(${(lift.value * RISE).toFixed(2)}px) ` +
      `rotateZ(${turn.value.toFixed(3)}deg) rotateX(${nod.value.toFixed(3)}deg) ` +
      `rotateY(${(lean.value + over.value).toFixed(3)}deg) scale(${size.value.toFixed(4)})`;
    this.cast();
    this.parts.dim.style.opacity = shade.value.toFixed(3);
    const glint = Math.max(0, light.value);
    this.parts.sheen.style.opacity = glint.toFixed(3);
    if (glint > 0) {
      const { w, h } = this.slot;
      this.parts.sheen.style.transform = `translate(${(this.lamp.x - w).toFixed(1)}px, ${(this.lamp.y - h).toFixed(1)}px)`;
    }
    this.showSide(over.value > 90);
  }

  /** The shadows: near and sharp when the card lies down, far and soft when it comes up. */
  private cast(): void {
    const { turn, size, over } = this.springs;
    const lift = Math.max(0, this.springs.lift.value);
    const wide = Math.max(0.06, Math.abs(Math.cos((over.value * Math.PI) / 180)));
    const grown = size.value * (1 + lift * 0.035);
    this.parts.shadow.style.transform =
      `translate3d(0, ${(lift * 30).toFixed(2)}px, 0) rotate(${turn.value.toFixed(3)}deg) ` +
      `scale(${(grown * wide).toFixed(4)}, ${grown.toFixed(4)})`;
    this.parts.contact.style.opacity = Math.max(0, 1 - lift * 0.9).toFixed(3);
    this.parts.wide.style.opacity = Math.min(1, 0.62 + lift * 0.38).toFixed(3);
  }

  /** The focus goes with the side: from the button that turned the card to the one that turns it back. */
  private showSide(back: boolean): void {
    if (back === "over" in this.body.dataset) return;
    const inside = this.element.contains(document.activeElement);
    if (back) this.body.dataset.over = "";
    else delete this.body.dataset.over;
    if (!inside) return;
    const side = back ? ".deck-card-back" : ".deck-card-front";
    this.body.querySelector<HTMLElement>(`${side} [data-turn]`)?.focus({ preventScroll: true });
  }
}

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function fadeIn(element: HTMLElement): void {
  element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE, easing: "linear" });
}
