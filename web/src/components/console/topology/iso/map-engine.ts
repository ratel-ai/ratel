import { MapCamera, ZOOM } from "@/lib/views/project-entities/iso/camera";
import { cardPlace, insideWidget } from "@/lib/views/project-entities/iso/card-place";
import { mix } from "@/lib/views/project-entities/iso/collections";
import { ENTRANCE, type Entrance, entranceOf } from "@/lib/views/project-entities/iso/entrance";
import { hitAt } from "@/lib/views/project-entities/iso/hit";
import type { MapLayout } from "@/lib/views/project-entities/iso/layout";
import type { SystemsMap } from "@/lib/views/project-entities/iso/model";
import { Spring, Trip } from "@/lib/views/project-entities/iso/motion";
import { px } from "@/lib/views/project-entities/iso/paths";
import { type Axes, axesAt, matrixOf, type Point } from "@/lib/views/project-entities/iso/project";
import { blockIn, type Home, homeAt, screenOf, TURN } from "@/lib/views/project-entities/iso/turn";
import { type Way, wayOf } from "@/lib/views/project-entities/iso/way";
import { dotsPainter, type PaintDots } from "./paint-dots";
import { drawingPainter, type PaintDrawing } from "./paint-drawing";
import { NamesPainter } from "./paint-names";
import { BACK, type MapFrame } from "./scene";
import { shareText } from "./write";

/**
 * One frame of the map after the other: the camera, the turn, the light on the path of the focus
 * and the entrance. It writes the elements that React drew, and React does not render in a frame.
 */

export interface MapSurface {
  drawing: SVGSVGElement;
  dots: SVGSVGElement;
  grid: SVGRectElement;
  names: HTMLElement;
  /** The card, while one is open. */
  card: () => HTMLElement | null;
}

/** What the reader looks at: ids of systems and lines. */
export interface Attention {
  /** Under the pointer or the focus of the keyboard. */
  focus: string | null;
  /** The system whose card stays open. */
  picked: string | null;
  /** What stays clear; null: everything. */
  lit: ReadonlySet<string> | null;
}

/** The light goes back and comes again in about 220 ms. */
const LIGHT = 0.3;
/** The lines of a path become this much stronger. The line under the pointer becomes fully strong. */
const PATH = 0.6;
/** With less motion the map only appears, in this time, in seconds. */
const VEIL = 0.3;
/** A system is in view when its middle has this distance from the edge of the widget, in px. */
const INSIDE = 56;
/** When a card gets a better place, it goes there in about this time, in seconds. */
const CARD_GOES = 0.09;
/** The first card comes softly, in ms. The one after an open card is there at once. */
const CARD_FADE = 180;

export class MapEngine {
  private readonly camera = new MapCamera();
  private readonly turn = new Trip(0);
  private readonly path = new Spring(0, LIGHT);
  private readonly veil = new Trip(1);
  private readonly systems = new Map<string, { lit: Spring; lift: Spring }>();
  private readonly lines = new Map<string, { lit: Spring; near: Spring }>();
  private attention: Attention = { focus: null, picked: null, lit: null };
  private pointer: Point | null = null;
  private age: number;
  /** Asks for the next frame, when the loop sleeps. */
  private readonly wake: () => void;
  private still = false;
  private dirty = true;
  private painted: Painted | null = null;
  private frame: (MapFrame & { home: Home }) | null = null;
  private axes: Axes = axesAt(0);
  /** The system that keeps its place while the camera turns. */
  private held: (Point & { id: string }) | null = null;
  private card: { id: string; offset: Point; wanted: Point; at: Point; size: string } | null = null;
  private last: Point | null = null;
  private hasCard = false;

  constructor(
    private readonly surface: MapSurface,
    { entrance, wake }: { entrance: boolean; wake: () => void },
  ) {
    this.wake = wake;
    this.age = entrance ? 0 : ENTRANCE + 1;
  }

  /** It has a layout, so its entrance began. */
  get drew(): boolean {
    return this.painted !== null;
  }

  /** With `prefers-reduced-motion`, nothing moves: changes are short fades. */
  setStill(still: boolean): void {
    if (still === this.still) return;
    this.still = still;
    if (still && this.age < ENTRANCE) this.veil.set(0).go(1, VEIL);
    this.changed();
  }

  /** A new graph, or a new size of the widget. The elements of the drawing are already on the page. */
  setLayout(layout: MapLayout): void {
    const { painted, frame, camera } = this;
    const { map, side, above } = layout;
    const ways = waysOf(side.parts);
    const order = map.systems
      .map(({ id }) => ({ id, y: screenOf(side, id)?.y ?? 0 }))
      .sort((a, b) => a.y - b.y)
      .map(({ id }) => id);
    const plates = side.parts.flatMap((part) => part.plates.map((plate) => plate.id));
    this.painted = {
      map,
      layout,
      drawing: drawingPainter(this.surface.drawing, side.parts),
      names: new NamesPainter(this.surface.names, map, layout.words),
      dots: dotsPainter(this.surface.dots, map, side.parts, ways),
      entrance: entranceOf(order, plates),
      parts: null,
      ways,
    };
    for (const { id } of map.systems)
      if (!this.systems.has(id))
        this.systems.set(id, { lit: new Spring(1, LIGHT), lift: new Spring(0, LIGHT) });
    for (const { id } of map.lines)
      if (!this.lines.has(id))
        this.lines.set(id, { lit: new Spring(1, LIGHT), near: new Spring(0, LIGHT) });
    this.light();
    this.changed();
    this.card = null;
    if (!painted || !frame || !camera.moved) return;
    // The reader moved the map before: the middle of the view stays.
    const old = painted.layout;
    const middle = { x: old.width / 2, y: old.height / 2 };
    const near = this.nearest(middle, (id) => map.system(id) !== undefined);
    const home = homeAt(side, above, this.turn.value, layout);
    camera.keepZoom(frame.zoom, home.zoom);
    if (near) {
      const x = layout.width / 2 + near.x - middle.x;
      const y = layout.height / 2 + near.y - middle.y;
      camera.hold(screenOf(home, near.id) ?? near, { x, y });
    }
  }

  setAttention(attention: Attention): void {
    this.attention = attention;
    this.light();
    this.changed();
  }

  /** The place of the pointer: the card of a line stands there. */
  setPointer(pointer: Point | null): void {
    this.pointer = pointer;
    this.wake();
  }

  /** A card came or went. */
  cardChanged(open: boolean): void {
    if (!open) this.hasCard = false;
    this.wake();
  }

  zoom(factor: number, at?: Point): void {
    const { width = 0, height = 0 } = this.painted?.layout ?? {};
    this.camera.zoom(factor, at?.x ?? width / 2, at?.y ?? height / 2);
    this.changed();
  }

  zoomStep(direction: 1 | -1): void {
    this.zoom(ZOOM.step ** direction);
  }

  drag(dx: number, dy: number): void {
    this.held = null;
    this.camera.drag(dx, dy);
    this.changed();
  }

  release(): void {
    this.camera.release();
    this.changed();
  }

  fit(): void {
    this.held = null;
    this.camera.fit();
    this.changed();
  }

  /** Turns the map: 1 is the view from above. */
  turnTo(flat: 0 | 1): void {
    const { layout } = this.painted ?? {};
    if (!layout || this.turn.target === flat) return;
    this.held = this.camera.moved
      ? this.nearest({ x: layout.width / 2, y: layout.height / 2 })
      : null;
    if (this.still) {
      this.turn.set(flat);
      this.veil.set(0).go(1, VEIL);
    } else this.turn.go(flat, TURN);
    this.changed();
  }

  /** Brings a system into the middle, but only when the reader does not see it. */
  goTo(id: string): void {
    const { painted, frame } = this;
    if (!painted || !frame) return;
    const { width, height, side, above } = painted.layout;
    const now = screenOf(frame, id);
    if (!now) return;
    const inView =
      now.x > INSIDE && now.y > INSIDE && now.x < width - INSIDE && now.y < height - INSIDE;
    if (inView) return;
    const place = screenOf(homeAt(side, above, this.turn.target, painted.layout), id);
    if (!place) return;
    this.camera.show(place);
    this.changed();
  }

  /** The system or the line at a place of the widget. */
  hit(at: Point): string | null {
    if (!this.frame || !this.painted) return null;
    return hitAt(this.frame, this.painted.names.boxes, this.painted.ways, at);
  }

  /** An id of a system, and not of a line. */
  isSystem(id: string): boolean {
    return this.painted?.map.system(id) !== undefined;
  }

  /**
   * Moves everything by `seconds` and writes what changed. True when the next frame has something
   * to do too.
   */
  step(seconds: number): boolean {
    const { painted, still, turn, camera, attention } = this;
    if (!painted) return false;
    const { layout, names, entrance } = painted;
    const turned = turn.step(seconds);
    if (turned || this.axes.flat !== turn.value) this.axes = axesAt(turn.value);
    const home = homeAt(layout.side, layout.above, turn.value, layout);
    if (this.held) {
      const place = screenOf(home, this.held.id);
      if (place) camera.hold(place, this.held);
      if (turn.rests) this.held = null;
    }
    const view = camera.step(seconds, home, layout, still);
    const lights = this.stepLight(seconds);
    // During the turn the zoom goes from one view to the other. What the user did to it decides.
    const near = view.zoom / home.zoom;
    const fades =
      turn.value > 0.5
        ? names.step(seconds, near * layout.above.zoom, layout.allRowsFrom)
        : names.step(seconds, near * layout.side.zoom);
    const veiled = this.veil.step(seconds);
    const entering = !still && this.age < ENTRANCE;
    this.age += seconds;
    const changed = this.dirty || turned || camera.moving || lights || fades || veiled || entering;
    this.dirty = false;
    if (changed) {
      const age = still ? ENTRANCE : Math.min(this.age, ENTRANCE);
      const frame = this.frameOf(home, view, age);
      if (painted.parts !== home.parts) {
        painted.parts = home.parts;
        painted.ways = waysOf(home.parts);
      }
      this.frame = frame;
      painted.drawing(frame);
      this.paintGrid(frame, entrance.grid(age));
      this.surface.drawing.style.opacity = shareText(this.veil.value);
      const need = (id: string) => {
        if (id === attention.focus || id === attention.picked) return 2;
        return attention.lit?.has(id) ? 1 : 0;
      };
      const clearness = (id: string) => entrance.name(id, age) * this.veil.value;
      if (names.paint(frame, layout.controls, need, clearness)) this.dirty = true;
      // The movements of this frame may need another one.
      if (!turn.rests || camera.moving || entering || !this.veil.rests || lights || fades)
        this.dirty = true;
    }
    if (this.frame && !still)
      painted.dots(
        this.frame,
        painted.ways,
        // The points wait while the map goes to another place.
        camera.moving || !turn.rests ? 0 : seconds,
        entrance.dots(this.age),
      );
    return this.placeCard(seconds) || this.dirty || !still;
  }

  // — Helpers ————————————————————————————————————————————————————————————————

  private changed(): void {
    this.dirty = true;
    this.wake();
  }

  private light(): void {
    const { focus, picked, lit } = this.attention;
    this.path.to(lit ? 1 : 0);
    for (const [id, light] of this.systems) {
      light.lit.to(!lit || lit.has(id) ? 1 : 0);
      light.lift.to(!this.still && (id === focus || id === picked) ? 1 : 0);
    }
    for (const [id, light] of this.lines) {
      light.lit.to(!lit || lit.has(id) ? 1 : 0);
      light.near.to(id === focus ? 1 : 0);
    }
  }

  private stepLight(seconds: number): boolean {
    let moves = this.path.step(seconds);
    for (const { lit, lift } of this.systems.values())
      for (const one of [lit, lift]) moves = one.step(seconds) || moves;
    for (const { lit, near } of this.lines.values())
      for (const one of [lit, near]) moves = one.step(seconds) || moves;
    return moves;
  }

  private frameOf(
    home: Home,
    view: Point & { zoom: number },
    age: number,
  ): MapFrame & { home: Home } {
    const entrance = this.painted!.entrance;
    const done = age >= ENTRANCE;
    return {
      home,
      flat: home.flat,
      axes: this.axes,
      parts: home.parts,
      origins: home.origins,
      ...view,
      system: (id) => {
        const { lit, lift } = this.systems.get(id)!;
        const own = done ? HERE : entrance.block(id, age);
        return { lit: mix(BACK, 1, lit.value), lift: lift.value, ...own };
      },
      line: (id) => {
        const { lit, near } = this.lines.get(id)!;
        const { from = "", to = "" } = this.painted!.map.line(id) ?? {};
        return {
          lit: mix(BACK, 1, lit.value),
          strong: Math.max(near.value, this.path.value * lit.value * PATH),
          grown: done ? 1 : entrance.line(from, to, age),
        };
      },
      plate: (id) => (done ? HERE : entrance.plate(id, age)),
    };
  }

  private paintGrid({ flat, zoom, x, y, origins }: MapFrame, show: number): void {
    const origin = origins[0] ?? { x: 0, y: 0 };
    const place = `${px(x + zoom * origin.x)} ${px(y + zoom * origin.y)}`;
    const grid = this.surface.grid;
    grid.setAttribute("transform", `matrix(${matrixOf(axesAt(flat, zoom))} ${place})`);
    grid.setAttribute("opacity", shareText(show * this.veil.value));
  }

  private nearest(
    { x, y }: Point,
    accepts: (id: string) => boolean = () => true,
  ): (Point & { id: string }) | null {
    const { painted, frame } = this;
    if (!painted || !frame) return null;
    let best: (Point & { id: string; far: number }) | null = null;
    for (const { id } of painted.map.systems) {
      const at = accepts(id) ? screenOf(frame, id) : null;
      if (!at) continue;
      const far = Math.hypot(at.x - x, at.y - y);
      if (!best || far < best.far) best = { id, far, ...at };
    }
    return best;
  }

  /** The card goes with its system. When the map stands still again, it looks for a better place. */
  private placeCard(seconds: number): boolean {
    const element = this.surface.card();
    const { painted, frame, pointer } = this;
    const id = element?.dataset.isoCard;
    if (element && !this.hasCard) {
      this.hasCard = true;
      element.animate([{ opacity: 0 }, { opacity: 1 }], CARD_FADE);
    }
    if (!element || !id || !painted || !frame) {
      this.card = null;
      this.last = null;
      return false;
    }
    const ofLine = blockIn(frame, id) === null;
    const at = ofLine ? pointer : screenOf(frame, id);
    if (!at) return false;
    const { layout, map, names } = painted;
    const size = { w: element.offsetWidth, h: element.offsetHeight };
    const sizeKey = `${size.w}x${size.h}`;
    const moved = (from: Point, by: number) => Math.hypot(at.x - from.x, at.y - from.y) > by;
    const rests = this.last !== null && !moved(this.last, 0.5);
    this.last = at;
    const known = this.card?.id === id && this.card.size === sizeKey ? this.card : null;
    if (!known || (!ofLine && rests && moved(known.at, 8))) {
      const place = cardPlace({
        id,
        path: map.path(id),
        scene: frame,
        names: names.boxes,
        controls: layout.controls,
        card: size,
        widget: layout,
        pointer: ofLine ? at : null,
      });
      if (!place) return false;
      const wanted = { x: place.x - at.x, y: place.y - at.y };
      this.card = { id, size: sizeKey, wanted, at, offset: known?.offset ?? wanted };
    }
    const { offset, wanted } = this.card!;
    const share = this.still ? 1 : 1 - Math.exp(-seconds / CARD_GOES);
    offset.x = mix(offset.x, wanted.x, share);
    offset.y = mix(offset.y, wanted.y, share);
    const { x, y } = insideWidget({ x: at.x + offset.x, y: at.y + offset.y }, size, layout);
    const transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    if (element.style.transform !== transform) element.style.transform = transform;
    return !rests || Math.hypot(offset.x - wanted.x, offset.y - wanted.y) > 0.5;
  }
}

interface Painted {
  map: SystemsMap;
  layout: MapLayout;
  drawing: PaintDrawing;
  names: NamesPainter;
  dots: PaintDots;
  entrance: Entrance;
  /** The places that `ways` are of. */
  parts: Home["parts"] | null;
  ways: ReadonlyMap<string, Way>;
}

/** A thing after its entrance. */
const HERE = { show: 1, high: 0, sink: 0 } as const;

const waysOf = (parts: Home["parts"]): Map<string, Way> =>
  new Map(parts.flatMap((part) => part.lines.map((line) => [line.id, wayOf(line)] as const)));
