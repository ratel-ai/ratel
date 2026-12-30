import { type ReedsForm, reedsForm, type StemsPicture } from "./forms";
import { fadeOf, type PlateFrame, quietOf } from "./frame";
import { Lines } from "./lines";
import { chance, createNoise, mix, smooth } from "./noise";
import { type Plate, STILL } from "./plate";
import { drawAir, drawMoon, drawWater } from "./water";

/**
 * Some runs as reeds in calm water, one for each run. The tip of a reed stands over the water by the
 * time of its run, from zero, and its foot is where the run started. A run that failed has the accent
 * ink. The low grass around the feet says nothing.
 */

const noise = createNoise(53);
/** How far the wind bends the tip of a reed, as a share of its height. */
const WIND = 0.13;

export function reedsPlate(picture: StemsPicture, frame: PlateFrame): Plate {
  const form = reedsForm(picture, frame);
  const { window, base, reeds } = form;
  const { x, y, w, h } = window;
  const r = Math.min(w * 0.1, h * 0.12);
  // The moon stands where the reeds are low.
  const moon = { x: x + w * lowest(form), y: base - h * 0.2, r };
  const back = new Lines();
  drawAir(back, window, { top: base - h * 0.34, low: base - h * 0.05, salt: 23, clear: moon });
  drawMoon(back, moon, base);
  drawWater(
    back,
    {
      window,
      horizon: base - h * 0.035,
      floor: y + h,
      still: reeds.map((reed) => ({ x: reed.x, y: base })),
    },
    moon,
  );
  const front = new Lines();
  drawGrass(front, form);
  // The tall ones stand behind, so no reed hides a lower one.
  for (const reed of [...reeds].sort((a, b) => a.tip - b.tip)) drawReed(front, form, reed);
  return {
    setting: {
      window,
      fade: fadeOf(frame, window, { bottom: 60, arc: 10, rag: 34 }),
      quiet: quietOf(frame),
      finest: 2.6,
      madeFor: "light",
      peaks: false,
    },
    focus: { x: x + w / 2, y: base - h * 0.2 },
    layers: () => [back, front],
    ...STILL,
  };
}

/** The part of the width, at the left or at the right, where a moon has the most air. */
function lowest({ window, base, reeds }: ReedsForm): number {
  let [best, least] = [0.24, Number.POSITIVE_INFINITY];
  for (const at of [0.24, 0.76, 0.5]) {
    const near = reeds.filter(
      (reed) => Math.abs(reed.x - window.x - at * window.w) < window.w * 0.13,
    );
    const high = near.reduce((sum, reed) => sum + base - reed.tip, 0);
    if (high < least - 1) [best, least] = [at, high];
  }
  return best;
}

/** The place of a reed at a part of its height: upright at the foot, bent at the tip. */
function bentAt(base: number, { x, tip }: ReedsForm["reeds"][number], lean: number, s: number) {
  return { x: x + lean * s ** 2.2, y: base - (base - tip) * s };
}

function drawReed(lines: Lines, { base, room }: ReedsForm, reed: ReedsForm["reeds"][number]): void {
  const high = base - reed.tip;
  const own = chance(reed.index, 141);
  const lean = high * WIND * mix(0.75, 1.25, own);
  const ink = reed.failed ? "accent" : "plain";
  const ear = Math.min(high * 0.46, mix(30, 42, own));
  const thick = Math.min(9.5, room * 0.62, ear * 0.34);
  const from = 1 - ear / high;
  const steps = 18;
  // The paper shows around a reed, so it stands clear of the lines behind it.
  for (const [tint, more] of [
    ["bare", 4],
    [ink, 0],
  ] as const) {
    lines.begin("rule", tint, { hold: 1 });
    for (let i = 0; i <= steps; i++) {
      const s = (i / steps) * (from + 0.02);
      const { x, y } = bentAt(base + 3, reed, lean, s);
      lines.add(x, y, mix(2.3, 1.3, s) + more, 1);
    }
    lines.end();
  }
  if (ear < 3) return;
  lines.begin("rule", "bare", { hold: 1 });
  for (let i = 0; i <= 12; i++) {
    const { x, y } = bentAt(base, reed, lean, mix(from, 1, i / 12));
    lines.add(x, y, thick * bodyOf(i / 12) + 4.5, 1);
  }
  lines.end();
  drawEar(lines, base, reed, { lean, from, thick, ear, ink });
  // Two long leaves come out of the stalk.
  for (const side of [1, -1]) {
    const start = mix(0.1, 0.3, chance(reed.index * 2 + side, 143)) * from;
    const long = Math.min(high * 0.42, 64) * mix(0.7, 1.1, chance(reed.index * 2 + side, 145));
    if (long < 14) continue;
    const foot = bentAt(base, reed, lean, start);
    const reach = side * Math.min(room * 0.75, long * 0.36) + long * WIND;
    blade(lines, foot.x, foot.y, long, reach, Math.min(2.3, room * 0.16), ink);
  }
}

/** The form of an ear from its foot to its tip: full, with a round end and a point. */
const bodyOf = (t: number) => Math.min(1, (t / 0.08) ** 0.5) * (1 - t ** 5) ** 0.7;

/** The ear, engraved with short strokes across it that bend as on a round thing. */
function drawEar(
  lines: Lines,
  base: number,
  reed: ReedsForm["reeds"][number],
  {
    lean,
    from,
    thick,
    ear,
    ink,
  }: { lean: number; from: number; thick: number; ear: number; ink: "accent" | "plain" },
): void {
  const gap = Math.max(2.3, thick / 3.6);
  const count = Math.max(3, Math.round(ear / gap));
  for (let k = 0; k <= count; k++) {
    const t = k / count;
    const at = bentAt(base, reed, lean, mix(from, 1, t));
    const half = (thick / 2) * Math.max(0.12, bodyOf(t));
    lines.begin("rule", ink, { hold: 1 });
    for (let i = 0; i <= 6; i++) {
      const u = i / 3 - 1;
      // Light comes from the left: the strokes are wide there and thin at the right.
      const wide = gap * mix(0.86, 0.4, smooth(-0.3, 1, u)) * (1 - u ** 6) ** 0.5;
      // The top stroke is the tip, at the exact height.
      const drop = t === 1 ? 0 : (1 - u * u) * half * 0.42;
      lines.add(at.x + u * half, at.y + drop + (t === 1 ? 0 : -half * 0.1), Math.max(0.5, wide), 1);
    }
    lines.end();
  }
}

/** One blade of grass: thin at the root, full in the middle, a point at the tip. */
export function blade(
  lines: Lines,
  x: number,
  y: number,
  high: number,
  lean: number,
  wide: number,
  ink: "ink" | "accent" | "plain",
): void {
  for (const [tint, more] of [
    ["bare", 1.8],
    [ink, 0],
  ] as const) {
    lines.begin("rule", tint, { hold: 1 });
    for (let i = 0; i <= 8; i++) {
      const s = i / 8;
      const body = (0.35 + 1.5 * s) * (1 - s) ** 0.8;
      lines.add(
        x + lean * s * s,
        y - high * (s * 1.25 - s * s * 0.25),
        wide * body + more * (1 - s * 0.7),
        1,
      );
    }
    lines.end();
  }
}

/** Low grass at the shore between the reeds, in tufts. */
function drawGrass(lines: Lines, { window, base }: ReedsForm): void {
  for (let i = 0; i * 4.2 < window.w; i++) {
    const x = window.x + i * 4.2 + (chance(i, 151) - 0.5) * 5;
    const clump = 0.5 + noise(x / 30, 3.3);
    if (chance(i, 152) > 0.2 + clump * 0.9) continue;
    const high = mix(5, 17, chance(i, 153) ** 1.4) * (0.5 + clump * 0.7);
    const lean = high * (0.2 + noise(x / 50, 9) * 0.5 + (chance(i, 154) - 0.5) * 0.5);
    blade(lines, x, base + 2 + chance(i, 155) * 3, high, lean, 1.5, "ink");
  }
}
