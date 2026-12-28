import { clamp } from "./collections";

/** The movements of the map, solved exactly: the same time gives the same place at each frame rate. */

/** A value that goes to its target, fast at first, and stops there without a bounce. */
export class Spring {
  velocity = 0;
  target: number;

  constructor(
    public value: number,
    /** About the time of the movement, in seconds. */
    private readonly response: number,
  ) {
    this.target = value;
  }

  to(target: number): this {
    this.target = target;
    return this;
  }

  set(value: number): this {
    this.value = value;
    this.target = value;
    this.velocity = 0;
    return this;
  }

  get rests(): boolean {
    return this.value === this.target && this.velocity === 0;
  }

  /** Moves by `seconds`; true while it moves. */
  step(seconds: number): boolean {
    if (this.rests) return false;
    if (seconds <= 0) return true;
    const pull = (2 * Math.PI) / this.response;
    const away = this.value - this.target;
    const lead = this.velocity + pull * away;
    const decay = Math.exp(-pull * seconds);
    this.value = this.target + (away + lead * seconds) * decay;
    this.velocity = (this.velocity - pull * lead * seconds) * decay;
    if (Math.abs(this.value - this.target) < REST && Math.abs(this.velocity) < REST * 12)
      this.set(this.target);
    return true;
  }
}

/**
 * A number on its way to another one in a known time. It starts and stops softly. A new target in
 * the middle of the way keeps the speed, so nothing jumps.
 */
export class Trip {
  private speed = 0;
  private from: number;
  private push = 0;
  private time = 0;
  private gone = 0;
  target: number;

  constructor(public value: number) {
    this.from = value;
    this.target = value;
  }

  go(target: number, seconds: number): this {
    [this.from, this.push, this.time, this.gone] = [this.value, this.speed, seconds, 0];
    this.target = target;
    return this;
  }

  set(value: number): this {
    [this.value, this.from, this.target] = [value, value, value];
    [this.speed, this.push, this.time, this.gone] = [0, 0, 0, 0];
    return this;
  }

  get rests(): boolean {
    return this.gone >= this.time;
  }

  /** Moves by `seconds`; true while it moves. */
  step(seconds: number): boolean {
    if (this.rests) return false;
    this.gone = Math.min(this.time, this.gone + seconds);
    if (this.rests) {
      this.set(this.target);
      return true;
    }
    const { from, push, time, target } = this;
    const s = this.gone / time;
    const far = target - from;
    this.value =
      from +
      push * time * (s - 6 * s ** 3 + 8 * s ** 4 - 3 * s ** 5) +
      far * (10 * s ** 3 - 15 * s ** 4 + 6 * s ** 5);
    this.speed =
      push * (1 - 18 * s ** 2 + 32 * s ** 3 - 15 * s ** 4) +
      (far / time) * (30 * s ** 2 - 60 * s ** 3 + 30 * s ** 4);
    return true;
  }
}

/** From 0 to 1 in `time` seconds: fast at first, and then a long soft stop. */
export function soft(age: number, from: number, time: number): number {
  return 1 - (1 - clamp((age - from) / time)) ** 3;
}

/** Below this distance the eye sees no movement. */
const REST = 0.0004;
