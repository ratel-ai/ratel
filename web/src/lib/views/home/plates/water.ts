import type { Window } from "./frame";
import { engraveGlobe } from "./globe";
import { type Lines, rankOf } from "./lines";
import { chance, createNoise, mix, smooth, twice } from "./noise";

/** Calm water under a low moon: the ground of a picture whose data is not there, and of the reeds. */

const noise = createNoise(41);

export type Water = {
  window: Window;
  /** Where the water meets the sky, and where it ends. */
  horizon: number;
  floor: number;
  /** Things that stand in the water: a ring of still water is around each one. */
  still?: readonly { x: number; y: number }[];
};

export type Moon = { x: number; y: number; r: number };

/** Long level strokes. They are close together at the horizon and far apart near the eye. */
export function drawWater(lines: Lines, water: Water, moon?: Moon): void {
  const { window, horizon, floor, still = [] } = water;
  const { x: left, w } = window;
  let y = horizon;
  for (let k = 0; y < floor + 8; k++) {
    const near = (y - horizon) / (floor - horizon);
    const gap = mix(3.2, 5.4, near);
    const own = chance(k, 131);
    const row = Array.from({ length: Math.ceil((w + 12) / 4) + 1 }, (_, i) => {
      const x = left - 6 + i * 4;
      let bend = 0;
      let ring = 0;
      for (const one of still) {
        const far = Math.hypot((x - one.x) / 17, (y - one.y) / 7);
        if (far > 2.4) continue;
        bend += Math.sign(y - one.y || 1) * 1.5 * Math.exp(-((far - 0.9) ** 2) * 5);
        ring = Math.max(ring, Math.exp(-((far - 1) ** 2) * 7));
      }
      const swell = twice(noise, i / 30, k * 0.37 + 9) * mix(0.5, 2.6, near);
      // The way of the moon on the water: short bright strokes, wider near the eye.
      const away = moon ? Math.abs(x - moon.x) / (moon.r * mix(0.7, 1.5, near)) : 9;
      const glint = smooth(1.2, 0.45, away + 0.5 * noise(i / 3.2, k * 2.9) + (own - 0.5) * 0.6);
      return { x, y: y + swell + bend, ring, glint: k === 0 ? 0 : glint };
    });
    lines.begin("tone", "tone", { rank: rankOf(k) + 1, seed: own });
    row.forEach((at, i) => {
      // A stroke starts and ends in a point, and no two of them are equal.
      const run =
        noise((i * 4) / mix(58, 96, near) + own * 40, k * 0.63) + 0.35 * noise(i / 6, k * 1.7);
      const light = k === 0 ? 0.24 : 0.43 - 0.13 * smooth(-0.1, 0.7, run);
      const stroke = k === 0 ? 0.85 : mix(smooth(-0.3, 0.32, run), 1, 0.8 * at.ring);
      lines.add(at.x, at.y, gap, light, stroke * (1 - at.glint));
    });
    lines.end();
    if (moon) {
      lines.begin("tone", "tone", { rank: rankOf(k) + 1, seed: own, isTrue: true });
      row.forEach((at, i) => {
        const stroke = smooth(-0.55, 0.05, noise(i / 4.2, k * 3.1));
        lines.add(at.x, at.y, gap, 0.98, stroke * smooth(0.35, 0.9, at.glint));
      });
      lines.end();
    }
    y += gap;
  }
}

/** A moon with its seas. It ends in points at the horizon. */
export function drawMoon(lines: Lines, { x, y, r }: Moon, horizon: number): void {
  engraveGlobe(lines, {
    x,
    y,
    r,
    gap: Math.max(2.4, r / 11),
    lightAt(px, py) {
      const sea = smooth(0.05, 0.5, twice(noise, px * 1.5 + 4, py * 1.5) * 1.4);
      return 0.97 - sea * 0.24 - 0.1 * smooth(0.3, 1, px * 0.6 - py * 0.7);
    },
    tilt: 0.32,
    roll: -0.34,
    step: 3,
    keepAt: (_, py) => smooth(0, 5, horizon - py),
  });
}

/** Few long lines in the sky. Each one has its own length. */
export function drawAir(
  lines: Lines,
  { x: left, w }: Window,
  { top, low, salt, clear }: { top: number; low: number; salt: number; clear?: Moon },
): void {
  const count = 6;
  for (let k = 0; k < count; k++) {
    const at = mix(low, top, (k / (count - 1)) ** 1.1);
    lines.begin("rule", "ink", { seed: chance(k, salt) });
    for (let px = -6; px <= w + 6; px += 5) {
      const y = at + noise(px / 100, k * 5.3 + salt) * 1.6;
      const run = noise(px / 140 + k * 4.1, k * 2.3 + salt) + 0.3 * noise(px / 45, k * 3.7);
      const free = clear
        ? smooth(clear.r + 3, clear.r + 16, Math.hypot(left + px - clear.x, y - clear.y))
        : 1;
      lines.add(left + px, y, mix(1.1, 0.75, k / count), smooth(-0.02, 0.55, run) * free);
    }
    lines.end();
  }
}
