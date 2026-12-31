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
  /** The brightest lines take the light ink. False: only a moon and its light do. */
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

/** How far out of the print a line can start and still show in it, in CSS px. */
const NEAR = 12;

/** The widths of all lines. Below zero: a dark line. Out of the print there is none. */
function widthsOf(lines: Lines, inks: Inks, setting: PressSetting, to: Print): Float32Array {
  const left = to.x / to.density - NEAR;
  const top = to.y / to.density - NEAR;
  const right = (to.x + to.width) / to.density + NEAR;
  const bottom = (to.y + to.height) / to.density + NEAR;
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
      const x = points[at] as number;
      const y = points[at + 1] as number;
      if (x < left || x > right || y < top || y > bottom) continue;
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
  const widths = widthsOf(lines, inks, setting, to);
  const turn = turnOf(inks, setting);
  const peaks = Array.from({ length: STEPS + 1 }, (_, i) =>
    pack(between(inks.bright, inks.peak, i / STEPS)),
  );
  const dark = pack(inks.dark);
  const pixels = new Uint32Array(to.data.buffer, to.data.byteOffset, to.width * to.height);
  const { points } = lines;
  const { density } = to;
  // The two ends of a step of a line. The end of a step is the start of the next one.
  let a: End = { x: 0, y: 0, nx: 0, ny: 0, half: 0, body: 0 };
  let b: End = { ...a };
  for (const line of lines.list) {
    const bare = line.ink === "bare";
    const color = line.ink === "tone" ? null : pack(INK_OF[line.ink](inks));
    let fresh = false;
    for (let i = line.from; i < line.to; i++) {
      const width = widths[i] as number;
      // Nothing shows at this point, at the one before it or at the next one.
      const isEmpty =
        width === 0 &&
        (i === line.from || widths[i - 1] === 0) &&
        (i === line.to - 1 || widths[i + 1] === 0);
      if (isEmpty) {
        fresh = false;
        continue;
      }
      endAt(b, points, line, i, width * density, to);
      if (fresh && (a.body > 0 || b.body > 0)) {
        let ink = color;
        if (ink === null) {
          const at = i * POINT + 3;
          const light = Math.max(points[at] as number, points[at - POINT] as number);
          ink =
            width + (widths[i - 1] as number) < 0
              ? dark
              : (peaks[
                  setting.peaks === false && !line.isTrue
                    ? 0
                    : Math.round(smooth(0.6, 0.84, seenLight(light, line, turn, inks)) * STEPS)
                ] as number);
        }
        step(pixels, to.width, to.height, bare, ink, a, b);
      }
      fresh = true;
      const last = a;
      a = b;
      b = last;
    }
  }
}

/** A point of a line, in pixels: its place, its normal, half its width and how much ink it has. */
type End = { x: number; y: number; nx: number; ny: number; half: number; body: number };

function endAt(
  end: End,
  points: Float32Array,
  line: Line,
  i: number,
  width: number,
  to: Print,
): void {
  const at = i * POINT;
  const x = points[at] as number;
  const y = points[at + 1] as number;
  const before = i > line.from ? at - POINT : at;
  const after = i < line.to - 1 ? at + POINT : at;
  let inX = x - (points[before] as number);
  let inY = y - (points[before + 1] as number);
  let outX = (points[after] as number) - x;
  let outY = (points[after + 1] as number) - y;
  const long = Math.sqrt(inX * inX + inY * inY) || 1;
  const next = Math.sqrt(outX * outX + outY * outY) || 1;
  inX /= long;
  inY /= long;
  outX /= next;
  outY /= next;
  // The normal in the middle of the bend, longer in a sharp one. An end has only one side.
  const bendX = inX + outX;
  const bendY = inY + outY;
  const bend = Math.sqrt(bendX * bendX + bendY * bendY) || 1;
  const one = before === at || after === at;
  const miter = one ? 1 : 1 / Math.max(0.55, (bendX * inX + bendY * inY) / bend);
  const wide = Math.abs(width);
  end.x = x * to.density - to.x;
  end.y = y * to.density - to.y;
  end.nx = (-bendY / bend) * miter;
  end.ny = (bendX / bend) * miter;
  end.half = Math.max(1, wide) / 2;
  end.body = wide < SEEN ? 0 : Math.min(1, wide);
}

const INK_OF: Record<Exclude<Line["ink"], "tone">, (inks: Inks) => string> = {
  ink: (inks) => inks.ink,
  accent: (inks) => inks.accent,
  clear: (inks) => inks.clear,
  plain: (inks) => inks.plain,
  bare: (inks) => inks.dark,
};

/** Prints one step of a line, from edge to edge. */
function step(
  pixels: Uint32Array,
  width: number,
  height: number,
  bare: boolean,
  ink: number,
  a: End,
  b: End,
): void {
  const reach = Math.max(a.half, b.half) + 1;
  // The four corners, around the step.
  const x0 = a.x + a.nx * reach;
  const y0 = a.y + a.ny * reach;
  const x1 = b.x + b.nx * reach;
  const y1 = b.y + b.ny * reach;
  const x2 = b.x - b.nx * reach;
  const y2 = b.y - b.ny * reach;
  const x3 = a.x - a.nx * reach;
  const y3 = a.y - a.ny * reach;
  const top = Math.max(0, Math.ceil(Math.min(y0, y1, y2, y3) - 0.5));
  const bottom = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2, y3) - 0.5) - 1);
  if (bottom < top || Math.max(x0, x1, x2, x3) < 0 || Math.min(x0, x1, x2, x3) > width) return;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const long = Math.sqrt(dx * dx + dy * dy);
  if (long === 0) return;
  const ux = dx / long;
  const uy = dy / long;
  for (let row = top; row <= bottom; row++) {
    const y = row + 0.5;
    let left = 1e9;
    let right = -1e9;
    // Where the row crosses each side.
    if (y0 <= y !== y1 <= y) {
      const x = x0 + ((y - y0) / (y1 - y0)) * (x1 - x0);
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
    if (y1 <= y !== y2 <= y) {
      const x = x1 + ((y - y1) / (y2 - y1)) * (x2 - x1);
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
    if (y2 <= y !== y3 <= y) {
      const x = x2 + ((y - y2) / (y3 - y2)) * (x3 - x2);
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
    if (y3 <= y !== y0 <= y) {
      const x = x3 + ((y - y3) / (y0 - y3)) * (x0 - x3);
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
    const from = Math.max(0, Math.ceil(left - 0.5));
    const to = Math.min(width - 1, Math.ceil(right - 0.5) - 1);
    const py = y - a.y;
    for (let column = from; column <= to; column++) {
      const px = column + 0.5 - a.x;
      const along = Math.min(1, Math.max(0, (px * ux + py * uy) / long));
      const inside = a.half + (b.half - a.half) * along - Math.abs(px * uy - py * ux) + 0.5;
      if (inside <= 0) continue;
      const cover = Math.min(1, inside) * (a.body + (b.body - a.body) * along);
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
    return light < 0.2 ? bare + (0.2 - light) * 0.2 : Math.max(0.05, bare - (light - 0.2) * 0.7);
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
