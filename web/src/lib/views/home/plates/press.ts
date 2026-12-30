import type { Fade, Quiet, Window } from "./frame";
import { between, type Inks, rgb } from "./inks";
import { type Line, type Lines, POINT } from "./lines";
import { clamp, mix, smooth } from "./noise";

/**
 * The press: it makes a width and an ink for each point of each line, and prints the lines into the
 * pixels of a canvas. Tone comes only from the width. The canvas stays clear where no line is, so the
 * paper under it shows. The same lines on the same paper give the same pixels, in each browser.
 */

export type PressSetting = {
  window: Window;
  fade: Fade;
  quiet: readonly Quiet[];
  /** The least room between two lines: with less, each second line leaves. */
  finest: number;
  /**
   * The paper that the tones of the plate were made for; on the other kind they turn around. A paper in
   * the `middle` has dark and light lines: on a dark one, the tones between them become bare paper.
   */
  madeFor?: "dark" | "light" | "middle";
  /** How much the shadows of clouds move the width of the lines. */
  clouds?: number;
  /** The brightest lines take the light ink. */
  peaks?: boolean;
};

/** Where the press prints: the pixels of an `ImageData`, and the part of the picture that they show. */
export type Print = {
  /** Red, green, blue and alpha, not multiplied. */
  data: Uint8ClampedArray<ArrayBuffer>;
  /** In pixels. `x` and `y` are the first pixel, from the corner of the picture. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Pixels in one CSS px. */
  density: number;
};

/** The most of its room that a line fills: bare paper stays between two lines. */
export const MOST = 0.76;
/** Under this width, in pixels, a line leaves no mark. */
const SEEN = 0.02;
/** The steps between the bright ink and the light one. */
const STEPS = 15;

/** The widths of all lines. Below zero: a dark line. */
export function widthsOf(lines: Lines, inks: Inks, setting: PressSetting): Float32Array {
  const { points } = lines;
  const widths = new Float32Array(lines.count);
  const turn = turnOf(inks, setting);
  const { clouds = 0, finest } = setting;
  for (const line of lines.list) {
    const isTone = line.mode === "tone";
    const hand = line.seed * 91;
    for (let i = line.from; i < line.to; i++) {
      const at = i * POINT;
      let keep = points[at + 4] as number;
      if (keep <= 0) continue;
      const [x, y] = [points[at] as number, points[at + 1] as number];
      if (line.hold < 1) keep *= mix(kept(x, y, line.seed, setting), 1, line.hold);
      if (keep <= 0) continue;
      const size = points[at + 2] as number;
      const light = points[at + 3] as number;
      if (line.mode === "rule") {
        widths[i] = size * light * keep;
        continue;
      }
      // The hand of the engraver does not press with the same force all the time.
      keep *= 1 + 0.07 * Math.sin(x * 0.037 + hand);
      const space = share(size, line.rank, finest);
      if (space <= 0) continue;
      if (!isTone) {
        widths[i] = Math.min(light, MOST) * space * keep;
        continue;
      }
      let cover = covered(seenLight(light, line, turn, inks), inks);
      if (clouds > 0) cover *= 1 + clouds * cloud(x, y);
      widths[i] = clamp(cover, -MOST, MOST) * space * keep;
    }
  }
  return widths;
}

/**
 * Prints the lines, from back to front. A pixel takes ink by its distance to the middle of a line, so an
 * edge is as smooth in each browser, and a line thinner than a pixel is a faint one and not a row of
 * dots, as the shapes of a canvas are.
 */
export function engrave(to: Print, lines: Lines, inks: Inks, setting: PressSetting): void {
  const widths = widthsOf(lines, inks, setting);
  const turn = turnOf(inks, setting);
  const peaks = Array.from({ length: STEPS + 1 }, (_, i) =>
    pack(between(inks.bright, setting.peaks === false ? inks.bright : inks.peak, i / STEPS)),
  );
  const dark = pack(inks.dark);
  const pixels = new Uint32Array(to.data.buffer, to.data.byteOffset, to.width * to.height);
  const { points } = lines;
  const { density } = to;
  for (const line of lines.list) {
    const color = line.ink === "tone" ? null : pack(INK_OF[line.ink](inks));
    // The end of the last segment is the start of the next one: its place, its normal and its body.
    let [ax, ay, anx, any, aHalf, aBody] = [0, 0, 0, 0, 0, 0];
    for (let i = line.from; i < line.to; i++) {
      const at = i * POINT;
      const x = (points[at] as number) * density - to.x;
      const y = (points[at + 1] as number) * density - to.y;
      const width = widths[i] as number;
      const wide = Math.abs(width) * density;
      const half = Math.max(1, wide) / 2;
      const body = wide < SEEN ? 0 : Math.min(1, wide);
      // The normal in the middle of the bend, longer in a sharp one.
      const before = i > line.from ? at - POINT : at;
      const after = i < line.to - 1 ? at + POINT : at;
      let [inX, inY] = unit(points, before, at);
      let [outX, outY] = unit(points, at, after);
      if (before === at) [inX, inY] = [outX, outY];
      if (after === at) [outX, outY] = [inX, inY];
      const bend = Math.hypot(inX + outX, inY + outY) || 1;
      const [bx, by] = [(inX + outX) / bend, (inY + outY) / bend];
      const miter = 1 / Math.max(0.55, bx * inX + by * inY);
      const [nx, ny] = [-by * miter, bx * miter];
      if (i > line.from && (body > 0 || aBody > 0)) {
        let ink = color;
        if (ink === null) {
          const last = widths[i - 1] as number;
          const light = Math.max(points[at + 3] as number, points[at - POINT + 3] as number);
          ink =
            width + last < 0
              ? dark
              : (peaks[
                  Math.round(smooth(0.6, 0.84, seenLight(light, line, turn, inks)) * STEPS)
                ] as number);
        }
        segment(pixels, to.width, to.height, line.ink === "bare", ink, [
          ax,
          ay,
          anx,
          any,
          aHalf,
          aBody,
          x,
          y,
          nx,
          ny,
          half,
          body,
        ]);
      }
      [ax, ay, anx, any, aHalf, aBody] = [x, y, nx, ny, half, body];
    }
  }
}

const INK_OF: Record<Exclude<Line["ink"], "tone">, (inks: Inks) => string> = {
  ink: (inks) => inks.ink,
  accent: (inks) => inks.accent,
  clear: (inks) => inks.clear,
  bare: (inks) => inks.dark,
};

/** The way from one point to another one. */
function unit(points: Float32Array, a: number, b: number): [number, number] {
  const dx = (points[b] as number) - (points[a] as number);
  const dy = (points[b + 1] as number) - (points[a + 1] as number);
  const long = Math.sqrt(dx * dx + dy * dy);
  return long > 0 ? [dx / long, dy / long] : [1, 0];
}

/** One step of a line, from edge to edge: x, y, normal, half width and body of its two ends. */
type Ends = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

function segment(
  pixels: Uint32Array,
  width: number,
  height: number,
  bare: boolean,
  ink: number,
  [ax, ay, anx, any, aHalf, aBody, bx, by, bnx, bny, bHalf, bBody]: Ends,
): void {
  const reach = Math.max(aHalf, bHalf) + 1;
  // The four corners, around the segment.
  const [x0, y0] = [ax + anx * reach, ay + any * reach];
  const [x1, y1] = [bx + bnx * reach, by + bny * reach];
  const [x2, y2] = [bx - bnx * reach, by - bny * reach];
  const [x3, y3] = [ax - anx * reach, ay - any * reach];
  const top = Math.max(0, Math.ceil(Math.min(y0, y1, y2, y3) - 0.5));
  const bottom = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2, y3) - 0.5) - 1);
  if (bottom < top || Math.max(x0, x1, x2, x3) < 0 || Math.min(x0, x1, x2, x3) > width) return;
  const [dx, dy] = [bx - ax, by - ay];
  const long = Math.sqrt(dx * dx + dy * dy);
  if (long === 0) return;
  const [ux, uy] = [dx / long, dy / long];
  for (let row = top; row <= bottom; row++) {
    const y = row + 0.5;
    let [left, right] = [1e9, -1e9];
    const edge = (px: number, py: number, qx: number, qy: number) => {
      if (py <= y === qy <= y) return;
      const x = px + ((y - py) / (qy - py)) * (qx - px);
      if (x < left) left = x;
      if (x > right) right = x;
    };
    edge(x0, y0, x1, y1);
    edge(x1, y1, x2, y2);
    edge(x2, y2, x3, y3);
    edge(x3, y3, x0, y0);
    const from = Math.max(0, Math.ceil(left - 0.5));
    const to = Math.min(width - 1, Math.ceil(right - 0.5) - 1);
    for (let column = from; column <= to; column++) {
      const [px, py] = [column + 0.5 - ax, y - ay];
      const along = clamp((px * ux + py * uy) / long);
      const across = Math.abs(px * uy - py * ux);
      const cover =
        clamp(aHalf + (bHalf - aHalf) * along - across + 0.5) * (aBody + (bBody - aBody) * along);
      if (cover < 0.004) continue;
      const index = row * width + column;
      const under = pixels[index] as number;
      if (bare) pixels[index] = faded(under, cover);
      else pixels[index] = under === 0 ? withAlpha(ink, cover * 255) : over(under, ink, cover);
    }
  }
}

const withAlpha = (ink: number, alpha: number) =>
  ((ink & 0xffffff) | (Math.round(alpha) << 24)) >>> 0;

const faded = (under: number, cover: number) => withAlpha(under, (under >>> 24) * (1 - cover));

/** The ink over what is there already. */
function over(under: number, ink: number, cover: number): number {
  const rest = ((under >>> 24) / 255) * (1 - cover);
  const whole = cover + rest;
  const part = (shift: number) =>
    Math.round((((ink >>> shift) & 255) * cover + ((under >>> shift) & 255) * rest) / whole) <<
    shift;
  return withAlpha(part(0) | part(8) | part(16), whole * 255);
}

/** A color as one number, in the order of the bytes of an `ImageData`. */
function pack(color: string): number {
  const [r, g, b] = rgb(color);
  return r | (g << 8) | (b << 16);
}

/* The light ------------------------------------------------------------------------------------ */

type Turn = "to-light" | "to-dark" | "open" | null;

function turnOf(inks: Inks, { madeFor }: PressSetting): Turn {
  if (madeFor === "dark" && !inks.isDark) return "to-light";
  if (!inks.isDark) return null;
  return madeFor === "light" ? "to-dark" : madeFor === "middle" ? "open" : null;
}

/** The light of a point on this paper. */
function seenLight(light: number, { isTrue }: Line, turn: Turn, inks: Inks): number {
  // A moon is bright on each paper. Where white lines hardly show, thin dark ones draw its form.
  if (isTrue) return inks.isWeak ? clamp(0.86 - (1 - light) * 0.75, 0.05, 0.86) : light;
  if (turn === "to-light") {
    // Bare dark paper becomes bare light paper, and a bright line becomes a dark one.
    const { paper, dark, bright } = inks.tone;
    const bare = Math.sqrt((paper - dark) / Math.max(0.001, bright - dark));
    return light < 0.2 ? bare + (0.2 - light) * 0.2 : Math.max(0.05, bare - (light - 0.2) * 0.84);
  }
  if (turn === "open") return light - 0.2 * (1 - smooth(0.62, 0.95, light));
  return turn === "to-dark" ? clamp(0.2 + (0.93 - light) * 1.3, 0.2, 0.95) : light;
}

/** The share of its room that a line fills to give this light: above 0 bright, below 0 dark. */
function covered(light: number, { tone: { paper, dark, bright } }: Inks): number {
  const seen = clamp(light);
  const want = mix(dark, bright, seen * seen);
  const cover =
    want > paper
      ? (want - paper) / (bright - paper)
      : (want - paper) / Math.max(0.001, paper - dark);
  return Math.sign(cover) * Math.max(0, Math.abs(cover) - 0.02) * 1.02;
}

/** The room that a line has when finer lines leave the picture. */
function share(gap: number, rank: number, finest: number): number {
  if (gap >= finest) return gap;
  const need = Math.log2(finest / Math.max(gap, 0.02));
  const whole = Math.floor(need);
  if (rank < whole) return 0;
  const part = smooth(0, 1, need - whole);
  const unit = gap * 2 ** whole;
  return rank < whole + 0.5 ? unit * (1 - part) : unit * (1 + part);
}

const cloud = (x: number, y: number) =>
  Math.sin(x * 0.021 + y * 0.012) * Math.sin(x * 0.0083 - y * 0.019 + 1.7);

/** 1 where the picture is whole, 0 where the paper stays bare. */
function kept(x: number, y: number, seed: number, { window, fade, quiet }: PressSetting): number {
  const wave = 0.5 + 0.5 * Math.sin(x * 0.023 + seed * 61) * Math.cos(x * 0.0091 + seed * 23);
  const own = seed * 7.31;
  const rag = (own - Math.floor(own)) * 0.55 + wave * 0.45;
  let keep = 1;
  if (fade.bottom > 0) {
    const side = (x - window.x - window.w / 2) / Math.max(1, window.w / 2);
    const edge = window.y + window.h - fade.arc * side * side - fade.rag * rag;
    keep *= smooth(0, fade.bottom, edge - y);
  }
  if (fade.right > 0) {
    keep *= smooth(0, fade.right, window.x + window.w - fade.rag * 1.6 * rag - x);
  }
  if (fade.top > 0) keep *= smooth(0, fade.top, y - window.y - fade.rag * 0.6 * rag);
  if (fade.left > 0) keep *= smooth(0, fade.left, x - window.x - fade.rag * 0.6 * rag);
  for (const zone of quiet) {
    const away = Math.max(zone.from - y, y - zone.to);
    keep *= smooth(0, zone.soft, away - zone.rag * (rag - 0.35));
  }
  return keep;
}
