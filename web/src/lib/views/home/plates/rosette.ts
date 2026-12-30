import { type RosettePicture, rosetteForm } from "./forms";
import { fadeOf, type PlateFrame, quietOf } from "./frame";
import { type LineInk, Lines } from "./lines";
import { chance, clamp, mix } from "./noise";
import { type Plate, STILL } from "./plate";

/**
 * An ornament for a card with only text, and for the back of a card: three layers of guilloche around a
 * free centre. `seed` gives each card its own one. With `border`, a woven band goes around the card.
 */
export function rosettePlate(picture: RosettePicture, frame: PlateFrame): Plate {
  const { window, centre, radius } = rosetteForm(picture, frame);
  const lines = new Lines();
  drawLayers(lines, centre, radius, picture.seed ?? 1);
  const border = new Lines();
  if (picture.border) drawBorder(border, frame);
  const whole = { top: 0, right: 0, bottom: 0, left: 0, rag: 0, arc: 0 };
  return {
    setting: {
      window,
      fade: frame.place === "side" ? fadeOf(frame, window) : whole,
      quiet: picture.border ? [] : quietOf(frame),
      finest: 1,
    },
    focus: centre,
    layers: () => [lines, border],
    ...STILL,
  };
}

function layersOf(seed: number) {
  const pick = (salt: number, options: readonly [number, number, number]) =>
    options[Math.floor(chance(seed, salt) * 3)] as number;
  return [
    { from: 0.36, to: 0.6, petals: pick(141, [7, 8, 9]), lines: 9, ink: "clear", bend: 0.1 },
    { from: 0.5, to: 0.82, petals: pick(142, [10, 11, 13]), lines: 13, ink: "ink", bend: 0.16 },
    { from: 0.74, to: 1, petals: pick(143, [16, 18, 21]), lines: 11, ink: "ink", bend: 0.1 },
  ] as const;
}

/**
 * One layer is a wave that runs around the centre, many times with a small shift. The waves cross and
 * make the petals. A line swells at the top of its wave and gets thin where it dives.
 */
function drawLayers(
  lines: Lines,
  centre: { x: number; y: number },
  radius: number,
  seed: number,
): void {
  // A small rosette has fewer lines, not thinner ones.
  const share = Math.min(1, radius / 105);
  for (const layer of layersOf(seed)) {
    const middle = ((layer.from + layer.to) / 2) * radius;
    const reach = ((layer.to - layer.from) / 2) * radius;
    const steps = Math.round(clamp(middle * 2.6, 170, 460));
    const count = Math.max(4, Math.round(layer.lines * share));
    for (let k = 0; k < count; k++) {
      const shift = (k / count) * Math.PI * 2;
      lines.begin("rule", layer.ink, { hold: 1 });
      for (let i = 0; i <= steps; i++) {
        const angle = (i / steps) * Math.PI * 2;
        const phase = angle * layer.petals + shift;
        const wave = Math.sin(phase + layer.bend * Math.PI * Math.sin(phase * 2));
        const far = middle + reach * wave;
        const wide = mix(0.5, 1.35, (wave * 0.5 + 0.5) ** 1.6);
        lines.add(centre.x + Math.cos(angle) * far, centre.y + Math.sin(angle) * far, wide, 1);
      }
      lines.end();
    }
  }
  for (const [far, wide, ink] of [
    [0.31, 1.7, "accent"],
    [0.335, 0.7, "ink"],
    [1.025, 0.7, "ink"],
    [1.055, 1.5, "ink"],
  ] as const) {
    lines.begin("rule", ink, { hold: 1 });
    for (let i = 0; i <= 160; i++) {
      const angle = (i / 160) * Math.PI * 2;
      const at = far * radius;
      lines.add(centre.x + Math.cos(angle) * at, centre.y + Math.sin(angle) * at, wide, 1);
    }
    lines.end();
  }
}

/* The woven border ------------------------------------------------------------------------------- */

/** The middle of the band is this far from the edge, and its threads swing so far, in px. */
const INSET = 19;
const SWING = 4.6;

/** Two threads that pass over and under each other, between two fine lines. */
function drawBorder(lines: Lines, { width, height }: PlateFrame): void {
  const path = roundPath(width, height, INSET, 13);
  const waves = Math.round(path.long / 26) * 2;
  const thread = (side: number, from: number, to: number, ink: LineInk, wide: number) => {
    lines.begin("rule", ink, { hold: 1 });
    const steps = Math.max(6, Math.round(((to - from) * path.long) / 2.2));
    for (let i = 0; i <= steps; i++) {
      const s = from + ((to - from) * i) / steps;
      const { x, y, nx, ny } = path.at(s);
      const wave = Math.sin(s * waves * Math.PI) * side;
      lines.add(
        x + nx * wave * SWING,
        y + ny * wave * SWING,
        wide * (0.72 + 0.28 * Math.abs(wave)),
        1,
      );
    }
    lines.end();
  };
  for (const far of [-SWING - 3.6, SWING + 3.6]) {
    lines.begin("rule", "ink", { hold: 1 });
    const steps = Math.round(path.long / 4);
    for (let i = 0; i <= steps; i++) {
      const { x, y, nx, ny } = path.at(i / steps);
      lines.add(x + nx * far, y + ny * far, 0.8, 1);
    }
    lines.end();
  }
  thread(1, 0, 1, "ink", 1.5);
  thread(-1, 0, 1, "bare", 4.2);
  thread(-1, 0, 1, "ink", 1.5);
  // At each second crossing the first thread comes back over the other one.
  for (let k = 0; k < waves; k += 2) {
    const [at, reach] = [k / waves, 0.3 / waves];
    thread(1, at - reach, at + reach, "bare", 4.2);
    thread(1, at - reach * 1.35, at + reach * 1.35, "ink", 1.5);
  }
}

/** A rounded rectangle as a path: a place on it and its normal, for each part from 0 to 1. */
function roundPath(width: number, height: number, inset: number, r: number) {
  const [w, h] = [width - inset * 2, height - inset * 2];
  const bend = (Math.PI / 2) * r;
  // From the top, clockwise: the start of each side, its way, and the middle of the corner after it.
  const sides = [
    { x: inset + r, y: inset, dx: 1, dy: 0, long: w - 2 * r, cx: inset + w - r, cy: inset + r },
    {
      x: inset + w,
      y: inset + r,
      dx: 0,
      dy: 1,
      long: h - 2 * r,
      cx: inset + w - r,
      cy: inset + h - r,
    },
    {
      x: inset + w - r,
      y: inset + h,
      dx: -1,
      dy: 0,
      long: w - 2 * r,
      cx: inset + r,
      cy: inset + h - r,
    },
    { x: inset, y: inset + h - r, dx: 0, dy: -1, long: h - 2 * r, cx: inset + r, cy: inset + r },
  ];
  const long = sides.reduce((sum, side) => sum + side.long + bend, 0);
  return {
    long,
    at(part: number) {
      let rest = (((part % 1) + 1) % 1) * long;
      for (const [index, side] of sides.entries()) {
        if (rest <= side.long) {
          return {
            x: side.x + side.dx * rest,
            y: side.y + side.dy * rest,
            nx: side.dy,
            ny: -side.dx,
          };
        }
        rest -= side.long;
        if (rest <= bend) {
          const turn = -Math.PI / 2 + index * (Math.PI / 2) + rest / r;
          const [nx, ny] = [Math.cos(turn), Math.sin(turn)];
          return { x: side.cx + nx * r, y: side.cy + ny * r, nx, ny };
        }
        rest -= bend;
      }
      return { x: inset + r, y: inset, nx: 0, ny: -1 };
    },
  };
}
