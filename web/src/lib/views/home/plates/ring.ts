import type { RingCase } from "../pictures/ring";
import { type RingForm, type RingPicture, ringForm } from "./forms";
import { fadeOf, type PlateFrame, quietOf, type Window } from "./frame";
import { engraveGlobe } from "./globe";
import { Lines, POINT, rankOf } from "./lines";
import { chance, clamp, createNoise, mix, smooth, twice } from "./noise";
import type { Plate, PlateState } from "./plate";

/**
 * A test as a ring of moons, one for each case. A full moon passes: it gives light, and the lines of
 * the sky swell around it. A moon that is full only with the fix has a rim in the accent ink. A thin
 * outline does not pass, and it leaves a dark gap in the ring of light. Many cases are thin ticks. The
 * centre stays free for the count, inside a dial.
 */

/** The room between two lines of the sky. */
const GAP = 3.5;
/** The space from a moon to the first line around it. */
const AWAY = 5.2;
/** How far the light of a moon reaches, in px: further away nothing changes with it. */
const LIT = 60;
/** How many moons give their light to one place of the sky. */
const NEAR = 5;
/** Between two moons far apart, the lines go along the ring at this distance, as a share of a moon. */
const ORBIT = 0.3;
/** The stars: turn around the centre in degrees, distance in rings, size. */
const STARS = [
  [-152, 1.42, 1],
  [-128, 1.24, 0.6],
  [-47, 1.3, 0.8],
  [-24, 1.5, 0.5],
  [22, 1.38, 0.9],
  [158, 1.36, 0.6],
  [178, 1.5, 0.8],
  [-100, 1.27, 0.5],
] as const;

/** The middle of a star is this far from the edges, so all of it is 12 px or more from them. */
const EDGE = 16;

const noise = createNoise(83);

export function ringPlate(picture: RingPicture, frame: PlateFrame): Plate {
  const form = ringForm(picture, frame);
  const sky = drawSky(form, frame.clear);
  const dial = drawDial(form);
  const orbit = drawOrbit(form);
  return {
    setting: {
      window: form.window,
      fade: fadeOf(
        frame,
        form.window,
        frame.place === "top" ? { bottom: 26, arc: 6, rag: 16 } : {},
      ),
      quiet: quietOf(frame),
      finest: 2.2,
      madeFor: "dark",
      clouds: 0.2,
    },
    focus: form.centre,
    fills: form.marks.filter((mark) => mark === "fixed").length,
    fillAt(order) {
      const found = form.marks.flatMap((mark, index) => (mark === "fixed" ? [index] : []))[order];
      return found ?? null;
    },
    near(index) {
      return form.marks[index] ? { ...form.markAt(index), r: form.r * 1.2 + LIT + 8 } : null;
    },
    layers({ filled, pointed: at }) {
      const pointed = at !== null && form.isMark(at) ? at : null;
      const state = { filled, pointed };
      const phases = phasesOf(form.marks, state.filled);
      lightSky(sky, phases, state.pointed);
      return [
        sky.lines,
        dial,
        orbit,
        form.isTicks ? drawTicks(form, state) : drawMoons(form, phases, state),
      ];
    },
  };
}

/** From 0 (new) to 1 (full) for each mark. */
function phasesOf(marks: readonly RingCase[], filled: number): number[] {
  let order = 0;
  return marks.map((mark) => {
    if (mark === "fixed") return clamp(filled - order++);
    return mark === "pass" ? 1 : 0;
  });
}

/* The sky --------------------------------------------------------------------------------------- */

type Sky = {
  lines: Lines;
  /** For each point: its light with no moon, the first of the moons near it, and the share of each. */
  base: number[];
  first: number[];
  shares: number[];
};

/**
 * Each line keeps an equal distance from the moons, so it bends around each one, and further out it
 * becomes a circle. Inside the ring there are only the first lines.
 */
function drawSky(form: RingForm, clear: PlateFrame["clear"] = []): Sky {
  const { window, centre, radius, r, isTicks } = form;
  const count = form.marks.length;
  const outer = radius + r;
  const lines = new Lines();
  const sky: Sky = { lines, base: [], first: [], shares: [] };
  const moons = form.marks.map((_, index) => form.markAt(index));
  const corner = Math.hypot(
    Math.max(centre.x - window.x, window.x + window.w - centre.x),
    window.h / 2,
  );
  const stars = STARS.flatMap(([turn, far, size]) => {
    const x = centre.x + Math.cos((turn * Math.PI) / 180) * far * outer;
    const y = centre.y + Math.sin((turn * Math.PI) / 180) * far * outer;
    const [left, right] = [window.x + EDGE, window.x + window.w - EDGE];
    // A star that is a little too far out comes in. One that is far out is not in the picture.
    if (x < left - 30 || x > right + 30 || y < window.y + EDGE) return [];
    if (y > window.y + window.h - EDGE) return [];
    const star = { x: clamp(x, left, right), y, size };
    return clear.some((place) => isNear(place, star)) ? [] : [star];
  });
  const apart = (Math.PI * 2) / count;
  // Ticks stand close together: each one gives less, so the light of all of them is the same.
  const power = isTicks ? Math.min(1, (apart * radius) / (2 * r)) : 1;
  for (const side of [1, -1]) {
    for (let k = 0; ; k++) {
      const away = AWAY + k * GAP;
      const middle = radius + side * (r + away);
      if (side > 0 ? middle > corner + 6 : middle < radius - r - 11) break;
      const steps = Math.round((middle * Math.PI * 2) / 3.6);
      if (steps < 3) continue;
      const own = chance(k, side > 0 ? 81 : 82);
      lines.begin("tone", "tone", { rank: side > 0 ? rankOf(k + 1) + 1 : 3, seed: own });
      for (let i = 0; i <= steps; i++) {
        const turn = (i / steps) * Math.PI * 2;
        const place = turn / apart;
        const nearest = Math.round(place);
        const second = nearest + (place > nearest ? 1 : -1);
        const orbit = radius + side * (r * (isTicks ? 1 : ORBIT) + away);
        const far = isTicks
          ? orbit
          : echo(form, r + away, orbit, (place - nearest) * apart, (place - second) * apart, side);
        const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
        const [x, y] = [centre.x + sin * far, centre.y - cos * far];
        // A line swells at the top of a moon, thins between two moons, and has its own length.
        const lobe = 0.5 + 0.5 * Math.cos((place - nearest) * Math.PI * 2);
        const swell = isTicks ? 1 : mix(1, 0.62 + 0.42 * lobe, Math.exp(-away / 30));
        const cloud = twice(noise, sin * 2.3 + far / 58, cos * 2.3 - far / 31) + (own - 0.5) * 0.3;
        const band =
          smooth(-0.04, 0.42, cloud) * smooth(16, 60, away) * (1 - 0.8 * smooth(90, 190, away));
        sky.base.push(0.165 + band * 0.36);
        sky.first.push(nearest - (NEAR >> 1));
        for (let step = 0; step < NEAR; step++) {
          // Each moon gives its light one time, also when there are only one or two.
          if (step >= count) {
            sky.shares.push(0);
            continue;
          }
          const moon = moons[wrapped(nearest - (NEAR >> 1) + step, count)] as {
            x: number;
            y: number;
          };
          const gone = Math.max(0, Math.hypot(x - moon.x, y - moon.y) - r);
          const reach = smooth(LIT, LIT * 0.6, gone);
          sky.shares.push(
            (0.44 * Math.exp(-gone / 8) + 0.21 * Math.exp(-gone / 36)) * reach * swell * power,
          );
        }
        let keep = 1;
        for (const star of stars) {
          keep = Math.min(keep, smooth(6, 17, Math.hypot(x - star.x, y - star.y)));
        }
        lines.add(x, y + noise(x / 60, k * 2.1) * 0.35, GAP, 0, keep);
      }
      lines.end();
    }
  }
  for (const { x, y, size } of stars) {
    const long = 2.2 + size * 1.8;
    for (const [dx, dy] of [
      [long, 0],
      [0, long],
    ] as const) {
      lines.begin("rule", "clear");
      lines.add(x - dx, y - dy, 1.5, 1);
      lines.add(x + dx, y + dy, 1.5, 1);
      lines.end();
    }
  }
  return sky;
}

/** The arms of a star and a little air, in px. */
const STAR = 7;
const isNear = ({ x, y, w, h }: Window, star: { x: number; y: number }) =>
  star.x > x - STAR && star.x < x + w + STAR && star.y > y - STAR && star.y < y + h + STAR;

/** Puts the light of each moon on the lines of the sky. The lines never move. */
function lightSky({ lines, base, first, shares }: Sky, phases: number[], pointed: number | null) {
  const count = phases.length;
  const powers = phases.map((phase, index) => phase * (index === pointed ? 1.6 : 1));
  for (let i = 0; i < base.length; i++) {
    let glow = 0;
    for (let step = 0; step < NEAR; step++) {
      glow +=
        (powers[wrapped((first[i] as number) + step, count)] as number) *
        (shares[i * NEAR + step] as number);
    }
    lines.points[i * POINT + 3] = (base[i] as number) + Math.min(0.7, glow);
  }
}

const wrapped = (index: number, count: number) => ((index % count) + count) % count;

/**
 * The distance from the centre of a line that stays `far` from the two nearest moons, and no nearer to
 * the ring than `orbit`.
 */
function echo(
  { radius }: RingForm,
  far: number,
  orbit: number,
  turnA: number,
  turnB: number,
  side: number,
): number {
  const from = (turn: number) => {
    const across = radius * Math.sin(turn);
    const rest = far * far - across * across;
    // A moon that is not in the way, or at the other side of the ring, does not bend the line.
    return rest <= 0 || Math.cos(turn) <= 0
      ? -1e6
      : radius * Math.cos(turn) * side + Math.sqrt(rest);
  };
  return side * softly(softly(from(turnA), from(turnB)), orbit * side);
}

/** The larger of two numbers, with no corner where they meet. */
function softly(a: number, b: number): number {
  const soft = 9;
  const near = Math.max(0, soft - Math.abs(a - b)) / soft;
  return Math.max(a, b) + near * near * soft * 0.25;
}

/* The marks ------------------------------------------------------------------------------------- */

function drawMoons(form: RingForm, phases: readonly number[], { pointed }: PlateState): Lines {
  const lines = new Lines();
  const gap = Math.max(2.1, form.r / 6.6);
  phases.forEach((phase, index) => {
    const { x, y, turn } = form.markAt(index);
    const r = form.r * (index === pointed ? 1.14 : 1);
    if (phase < 1) {
      lines.begin("rule", "ink", { hold: 1 });
      for (let i = 0; i <= 40; i++) {
        const at = (i / 40) * Math.PI * 2;
        // The outline swells at the side that looks at the count, as the edge of a new moon does.
        const wide = 0.95 + 0.45 * Math.cos(at - turn - Math.PI);
        lines.add(x + Math.cos(at) * (r - 1.2), y + Math.sin(at) * (r - 1.2), wide, 1 - phase);
      }
      lines.end();
    }
    if (phase <= 0) return;
    const sunX = Math.sin(Math.PI * phase);
    const sunZ = -Math.cos(Math.PI * phase);
    const own = index * 7.7;
    engraveGlobe(lines, {
      x,
      y,
      r,
      gap,
      lightAt(px, py, pz) {
        const lit = smooth(-0.04, 0.2, px * sunX + pz * sunZ);
        const sea = smooth(0, 0.5, noise(px * 1.25 + own, py * 1.25 + own * 0.3) * 1.3);
        // The lower right side turns away from the reader and gets less light.
        const round = 0.16 * smooth(0.35, 1, px * 0.6 - py * 0.75);
        return mix(0.3, 0.98 - sea * 0.27 - round, lit);
      },
      roll: -0.42 + (chance(index, 84) - 0.5) * 0.3,
      step: 2.2,
      salt: 85 + index,
      hold: 1,
    });
    if (form.marks[index] === "fixed" && phase > 0.4) drawRim(lines, x, y, r, turn, phase);
  });
  return lines;
}

/** The rim of a moon that the fix filled: a short stroke on its outer side. */
function drawRim(lines: Lines, x: number, y: number, r: number, turn: number, phase: number): void {
  const strength = smooth(0.4, 1, phase);
  const wide = Math.min(3.1, r * 0.22);
  lines.begin("rule", "accent", { hold: 1 });
  for (let i = 0; i <= 20; i++) {
    const s = i / 10 - 1;
    const at = turn + s * 1.2 * strength;
    const far = r + wide * 0.94;
    lines.add(
      x + Math.cos(at) * far,
      y + Math.sin(at) * far,
      wide * strength * (1 - s * s) ** 0.75,
      1,
    );
  }
  lines.end();
}

/** One tick for each mark: full and long when it passes, a hair when it does not. */
function drawTicks(form: RingForm, { pointed, filled }: PlateState): Lines {
  const lines = new Lines();
  const phases = phasesOf(form.marks, filled);
  const room = (Math.PI * 2 * form.radius) / form.marks.length;
  form.marks.forEach((mark, index) => {
    const { turn } = form.markAt(index);
    const phase = phases[index] as number;
    const long = form.r * mix(0.62, 1, phase) * (index === pointed ? 1.2 : 1);
    const wide = mix(0.9, Math.min(4.2, room * 0.5), phase);
    const ink = phase < 0.5 ? "ink" : mark === "fixed" ? "accent" : "plain";
    lines.begin("rule", ink, { hold: 1 });
    for (let i = 0; i <= 8; i++) {
      const s = i / 4 - 1;
      const far = form.radius + s * long;
      lines.add(
        form.centre.x + Math.cos(turn) * far,
        form.centre.y + Math.sin(turn) * far,
        wide * (1 - s * s) ** 0.5,
        1,
      );
    }
    lines.end();
  });
  return lines;
}

/** Few moons stand far apart: a thin line from each one to the next shows that they are one ring. */
function drawOrbit({ centre, radius, r, marks, isTicks }: RingForm): Lines {
  const lines = new Lines();
  const apart = (Math.PI * 2) / marks.length;
  const clear = (r + 7) / radius;
  if (isTicks || apart < clear * 2.4) return lines;
  for (let index = 0; index < marks.length; index++) {
    const from = -Math.PI / 2 + index * apart + clear;
    const long = apart - clear * 2;
    const steps = Math.max(24, Math.ceil((long * radius) / 4));
    lines.begin("rule", "ink", { hold: 1 });
    for (let i = 0; i <= steps; i++) {
      const s = i / steps;
      const turn = from + long * s;
      lines.add(
        centre.x + Math.cos(turn) * radius,
        centre.y + Math.sin(turn) * radius,
        1.7 * Math.sin(s * Math.PI) ** 0.7,
        1,
      );
    }
    lines.end();
  }
  return lines;
}

/** The dial between the marks and the count: a long tick for each moon, with short ones between. */
function drawDial({ centre, inner, marks, isTicks }: RingForm): Lines {
  const lines = new Lines();
  const style = { seed: 0.31, hold: 1 };
  lines.begin("rule", "ink", style);
  for (let i = 0; i <= 120; i++) {
    const turn = (i / 120) * Math.PI * 2;
    lines.add(
      centre.x + Math.cos(turn) * inner,
      centre.y + Math.sin(turn) * inner,
      0.7 * (0.7 + 0.3 * noise(i / 13, 5)),
      1,
    );
  }
  lines.end();
  // The short ticks are about as far apart in each ring.
  const each = isTicks ? 0 : Math.max(1, Math.round((inner * 1.13) / marks.length));
  const ticks = isTicks ? 60 : marks.length * each;
  for (let i = 0; i < ticks; i++) {
    const turn = -Math.PI / 2 + (i / ticks) * Math.PI * 2;
    const isLong = !isTicks && i % each === 0;
    const long = isLong ? 7.5 : 3.6;
    lines.begin("rule", isLong ? "clear" : "ink", style);
    for (const s of [0, 0.5, 1]) {
      const far = inner + 2 + long * s;
      lines.add(
        centre.x + Math.cos(turn) * far,
        centre.y + Math.sin(turn) * far,
        (isLong ? 1.6 : 1) * (1 - s * 0.6),
        1,
      );
    }
    lines.end();
  }
  return lines;
}
