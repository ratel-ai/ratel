import { clamp, mix } from "./collections";
import { Spring, Trip } from "./motion";
import type { Box } from "./names";
import type { Point } from "./project";

/**
 * What the user did to the first view of the map: a zoom and a shift on top of it. The first view
 * can change, because the widget or the turn changes, and the place of the user stays.
 */

export interface CameraHome extends Point {
  zoom: number;
  box: Box;
}

export const ZOOM = { least: 0.5, most: 2.5, step: 1.25 } as const;
const ZOOM_TIME = 0.42;
/** A way to another place takes this long, in seconds. */
const WAY = { fit: 0.7, show: 0.9 } as const;
/** The speed of a glide becomes a third in this time, in seconds. Below `rest` px each second it stops. */
const GLIDE = { time: 0.22, rest: 6 } as const;
/** This much of the map always stays in the widget, in px. */
const STAYS = 120;

interface Shift extends Point {
  k: number;
}

export class MapCamera {
  private now: Shift = { k: 1, x: 0, y: 0 };
  /** The zoom of the user as a logarithm: a step in and a step out have the same size. */
  private readonly level = new Spring(0, ZOOM_TIME);
  private at: Point = { x: 0, y: 0 };
  private readonly go = new Trip(1);
  private way: { from: Shift; to: Shift } | null = null;
  private home: CameraHome = { zoom: 1, x: 0, y: 0, box: { x: 0, y: 0, w: 1, h: 1 } };
  private size = { width: 1, height: 1 };
  private glide: Point = { x: 0, y: 0 };
  private pull: Point = { x: 0, y: 0 };
  private held = false;
  /** The view changes in this frame. */
  moving = false;

  /** The user changed the view. */
  get moved(): boolean {
    const { k, x, y } = this.now;
    return Math.abs(k - 1) > 0.001 || Math.hypot(x, y) > 0.5;
  }

  /** The camera of this frame. With `still`, each way is only a jump to its end. */
  step(
    seconds: number,
    home: CameraHome,
    size: { width: number; height: number },
    still = false,
  ): Point & { zoom: number } {
    this.home = home;
    this.size = size;
    this.moving = false;
    if (still) this.glide = { x: 0, y: 0 };
    if (this.way) this.stepWay(this.way, still ? Number.POSITIVE_INFINITY : seconds);
    else if (!this.level.rests) this.stepZoom(seconds, still);
    this.stepGlide(seconds);
    this.limit();
    const { k, x, y } = this.now;
    return { zoom: home.zoom * k, x: x + k * home.x, y: y + k * home.y };
  }

  /** A soft zoom that keeps the place x, y of the widget. */
  zoom(factor: number, x: number, y: number): void {
    this.way = null;
    this.glide = { x: 0, y: 0 };
    this.at = { x, y };
    const wanted = this.home.zoom * Math.exp(this.level.target) * factor;
    this.level.to(Math.log(clamp(wanted, ZOOM.least, ZOOM.most) / this.home.zoom));
  }

  /** Goes 1:1 with the hand. */
  drag(dx: number, dy: number): void {
    this.way = null;
    if (!this.held) this.glide = { x: 0, y: 0 };
    this.held = true;
    this.now.x += dx;
    this.now.y += dy;
    this.pull = { x: this.pull.x + dx, y: this.pull.y + dy };
  }

  /** The map glides, and stops softly. */
  release(): void {
    this.held = false;
  }

  /** Back to the first view. */
  fit(): void {
    this.start({ k: 1, x: 0, y: 0 }, WAY.fit);
  }

  /** Brings a place of the first view into the middle. */
  show(place: Point): void {
    const k = Math.exp(this.level.target);
    const { width, height } = this.size;
    this.start({ k, x: width / 2 - k * place.x, y: height / 2 - k * place.y }, WAY.show);
  }

  /** Puts a place of the first view at a place of the widget, now. */
  hold(place: Point, spot: Point): void {
    this.now.x = spot.x - this.now.k * place.x;
    this.now.y = spot.y - this.now.k * place.y;
  }

  /** Keeps the zoom that the user has when the first view gets another one. */
  keepZoom(zoom: number, home: number): void {
    this.way = null;
    this.now.k = zoom / home;
    this.level.set(Math.log(this.now.k));
  }

  private start(to: Shift, seconds: number): void {
    this.glide = { x: 0, y: 0 };
    this.way = { from: { ...this.now }, to };
    this.go.set(0).go(1, seconds);
  }

  private stepWay({ from, to }: { from: Shift; to: Shift }, seconds: number): void {
    this.moving = this.go.step(seconds);
    this.now = this.go.rests ? { ...to } : onWay(from, to, this.go.value);
    if (this.go.rests) this.way = null;
    this.level.set(Math.log(this.now.k));
  }

  private stepZoom(seconds: number, still: boolean): void {
    this.moving = true;
    if (still) this.level.set(this.level.target);
    else this.level.step(seconds);
    const { k, x, y } = this.now;
    const ratio = Math.exp(this.level.value) / k;
    this.now = {
      k: k * ratio,
      x: this.at.x - (this.at.x - x) * ratio,
      y: this.at.y - (this.at.y - y) * ratio,
    };
  }

  private stepGlide(seconds: number): void {
    for (const axis of ["x", "y"] as const) {
      if (this.held) {
        // The speed of the hand, over a few frames: the last frame alone is often 0.
        if (seconds > 0) this.glide[axis] = mix(this.glide[axis], this.pull[axis] / seconds, 0.35);
        this.moving ||= this.pull[axis] !== 0;
        this.pull[axis] = 0;
      } else if (this.glide[axis] !== 0) {
        this.moving = true;
        const left = Math.exp(-seconds / GLIDE.time);
        this.now[axis] += this.glide[axis] * GLIDE.time * (1 - left);
        this.glide[axis] *= left;
        if (Math.abs(this.glide[axis]) < GLIDE.rest) this.glide[axis] = 0;
      }
    }
  }

  /** The map cannot leave the widget. */
  private limit(): void {
    const { home, size, now } = this;
    const zoom = now.k * home.zoom;
    for (const [axis, long, room] of [
      ["x", home.box.w, size.width],
      ["y", home.box.h, size.height],
    ] as const) {
      const start = now.k * home[axis] + zoom * home.box[axis];
      const stays = Math.min(STAYS, (zoom * long) / 2, room / 2);
      const next = clamp(now[axis], stays - start - zoom * long, room - stays - start);
      if (next === now[axis]) continue;
      now[axis] = next;
      this.glide[axis] = 0;
    }
  }
}

/** Between two cameras there is one place of the map that does not move: the zoom goes in or out around it. */
function onWay(from: Shift, to: Shift, share: number): Shift {
  const ratio = to.k / from.k;
  if (Math.abs(ratio - 1) < 0.001)
    return {
      k: mix(from.k, to.k, share),
      x: mix(from.x, to.x, share),
      y: mix(from.y, to.y, share),
    };
  const k = from.k * ratio ** share;
  const still = (axis: "x" | "y") => (to[axis] - from[axis]) / (from.k - to.k);
  return {
    k,
    x: from.x + (from.k - k) * still("x"),
    y: from.y + (from.k - k) * still("y"),
  };
}
