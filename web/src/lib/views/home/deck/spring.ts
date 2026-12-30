/**
 * A damped spring, solved exactly: the same time gives the same place at 30, 60 or 120 frames per
 * second. It keeps its speed when it gets a new target, so a movement can change its mind.
 */

/** `response`: the time of one swing, in seconds. `damping`: 1 stops with no bounce. */
export type Feel = { response: number; damping: number };

/** How things feel. */
export const FEEL = {
  /** A card that finds its place. */
  card: { response: 0.52, damping: 0.8 },
  /** A card that lands: a little faster, with a visible settle. */
  land: { response: 0.42, damping: 0.68 },
  /** A card that leaves the hand and flies. */
  throw: { response: 0.46, damping: 0.9 },
  /** The tilt under the pointer, and its light. */
  tilt: { response: 0.4, damping: 0.86 },
  /** A light that goes out by itself. */
  slow: { response: 1.1, damping: 1 },
  /** A hit: fast, with a clear shake. */
  hit: { response: 0.24, damping: 0.42 },
  /** Shades. */
  fade: { response: 0.6, damping: 1 },
} as const satisfies Record<string, Feel>;

/** Below this distance and speed the eye sees no movement, so the spring rests. */
const REST = 0.0004;

export const spring = (value: number, feel: Feel = FEEL.card) => new Spring(value, feel);

export class Spring {
  value: number;
  target: number;
  velocity = 0;
  feel: Feel;

  constructor(value: number, feel: Feel) {
    this.value = value;
    this.target = value;
    this.feel = feel;
  }

  to(target: number, feel?: Feel): this {
    this.target = target;
    if (feel) this.feel = feel;
    return this;
  }

  /** Is at a place at once. */
  set(value: number): this {
    this.value = value;
    this.target = value;
    this.velocity = 0;
    return this;
  }

  /** Adds a push, in units per second. */
  push(velocity: number): this {
    this.velocity += velocity;
    return this;
  }

  get resting(): boolean {
    return this.value === this.target && this.velocity === 0;
  }

  /** Moves by `seconds`. True while it moves. */
  step(seconds: number): boolean {
    if (this.resting) return false;
    if (seconds <= 0) return true;
    const pull = (2 * Math.PI) / this.feel.response;
    if (this.feel.damping < 1) this.swing(seconds, pull);
    else this.creep(seconds, pull);
    const scale = Math.max(1, Math.abs(this.target));
    if (
      Math.abs(this.value - this.target) < REST * scale &&
      Math.abs(this.velocity) < REST * scale * 12
    ) {
      this.set(this.target);
    }
    return true;
  }

  /** Passes the target and comes back. */
  private swing(seconds: number, pull: number): void {
    const away = this.value - this.target;
    const { damping } = this.feel;
    const beat = pull * Math.sqrt(1 - damping * damping);
    const decay = Math.exp(-damping * pull * seconds);
    const cos = Math.cos(beat * seconds);
    const sin = Math.sin(beat * seconds);
    const lead = (this.velocity + damping * pull * away) / beat;
    this.value = this.target + decay * (away * cos + lead * sin);
    this.velocity = decay * (this.velocity * cos - (away * beat + damping * pull * lead) * sin);
  }

  /** Stops on the target. */
  private creep(seconds: number, pull: number): void {
    const away = this.value - this.target;
    const lead = this.velocity + pull * away;
    const decay = Math.exp(-pull * seconds);
    this.value = this.target + (away + lead * seconds) * decay;
    this.velocity = (this.velocity - pull * lead * seconds) * decay;
  }
}
