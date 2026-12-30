/**
 * The lines of a plate, from back to front. A line has a place, a size and a light at each point; the
 * press (`press.ts`) makes its width and its ink from them. Points are in CSS px.
 */

/**
 * What the numbers of a point say.
 *
 * - `tone`: `size` is the room to the next line, `light` goes from 0 (dark) to 1 (bright).
 * - `cover`: `size` is the room to the next line, `light` is the share of it that has ink.
 * - `rule`: `size` is the width in px, `light` its strength.
 */
export type LineMode = "tone" | "cover" | "rule";

/**
 * The ink of a line. `tone`: dark or bright, from the light at each point. `clear`: the light ink, or
 * the ink of the lines where the light one hardly shows. `plain`: data beside the data in the accent.
 * `bare` takes ink away: the paper shows.
 */
export type LineInk = "tone" | "ink" | "accent" | "clear" | "plain" | "bare";

export type LineStyle = {
  /** When the line leaves a picture with little room: 0 goes first. */
  rank?: number;
  /** From 0 to 1: the line's own hand. */
  seed?: number;
  /** 1 keeps the line whole at the edges of the picture and at the words. */
  hold?: number;
  /** Keeps the light on each paper: a moon is always bright. */
  isTrue?: boolean;
};

export type Line = Required<LineStyle> & {
  mode: LineMode;
  ink: LineInk;
  /** Its points in `Lines.points`: from the first one to the one after the last. */
  from: number;
  to: number;
};

/** A line of this rank never leaves. */
export const ALWAYS = 30;

/** The numbers of one point: x, y, size, light, keep. */
export const POINT = 5;

export class Lines {
  points = new Float32Array(4096 * POINT);
  readonly list: Line[] = [];
  count = 0;
  private open: Line | null = null;

  begin(
    mode: LineMode,
    ink: LineInk,
    { rank = ALWAYS, seed = 0.5, hold = 0, isTrue = false }: LineStyle = {},
  ): void {
    this.open = { mode, ink, rank, seed, hold, isTrue, from: this.count, to: this.count };
  }

  /** `keep` from 0 to 1 tapers the line at this point. */
  add(x: number, y: number, size: number, light: number, keep = 1): void {
    const at = this.count * POINT;
    if (at === this.points.length) {
      const wider = new Float32Array(at * 2);
      wider.set(this.points);
      this.points = wider;
    }
    const { points } = this;
    points[at] = x;
    points[at + 1] = y;
    points[at + 2] = size;
    points[at + 3] = light;
    points[at + 4] = keep;
    this.count++;
  }

  /** A line of one point leaves no mark. */
  end(): void {
    if (this.open && this.count - this.open.from > 1) {
      this.open.to = this.count;
      this.list.push(this.open);
    }
    this.open = null;
  }
}

/** The rank of line `index` of a family: 0 for each second line, 1 for each second of the rest. */
export function rankOf(index: number): number {
  let [rank, rest] = [0, Math.abs(index)];
  if (rest === 0) return ALWAYS;
  while ((rest & 1) === 0) {
    rest >>= 1;
    rank++;
  }
  return rank;
}
