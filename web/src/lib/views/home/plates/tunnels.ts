import { type TunnelPicture, type TunnelsForm, tunnelsForm } from "./forms";
import { fadeOf, type PlateFrame, quietOf } from "./frame";
import { ALWAYS, Lines, rankOf } from "./lines";
import { chance, clamp, createNoise, mix, smooth, twice } from "./noise";
import { type Plate, STILL } from "./plate";
import { blade } from "./reeds";
import { drawAir, drawMoon } from "./water";

/**
 * A run as a cut through the ground, with one tunnel for each step: its place across is the time, its
 * length is the time that the step took, and each step is one level deeper than the one before it. A
 * thin line is the run. The accent marks what the picture is about: the steps that failed, or else the
 * slowest one. The lines of the soil bend around the tunnels.
 */

/** The room between two lines of the soil, and the width of a column, in px. */
const GAP = 3.4;
const STEP = 3;
/** The wall of a tunnel lights the soil up to this distance. */
const FAR = 46;
/** Stones in the soil: x and depth as parts of the ground, and the size in px. */
const STONES = [
  [0.09, 0.62, 5.5],
  [0.2, 0.8, 7],
  [0.06, 0.88, 5],
  [0.9, 0.16, 6.5],
  [0.7, 0.1, 4],
  [0.95, 0.4, 4.5],
  [0.42, 0.9, 5],
] as const;
const noise = createNoise(67);

type Room = TunnelsForm["rooms"][number];
type Way = [number, number][];
/** One straight part of a way: from x, y to x, y. */
type Shaft = [number, number, number, number];

export function tunnelsPlate(picture: TunnelPicture, frame: PlateFrame): Plate {
  const form = tunnelsForm(picture, frame);
  const { window, surface } = form;
  const { x, w, h, y } = window;
  const air = surface - y;
  const r = Math.min(w * 0.075, air * 0.27);
  const moon = { x: x + w * (frame.place === "side" ? 0.7 : 0.8), y: y + air * 0.52, r };
  const ways = waysOf(form);
  const shafts = ways.flatMap((way) =>
    way.slice(1).map(([x1, y1], index): Shaft => [...(way[index] as [number, number]), x1, y1]),
  );
  const back = new Lines();
  drawAir(back, window, { top: y + air * 0.3, low: surface - 12, salt: 124, clear: moon });
  drawMoon(back, moon, surface);
  drawSoil(back, form, shafts);
  const front = new Lines();
  drawGrass(front, form);
  drawRun(front, form, ways);
  const marked = form.rooms.find((room) => room.marked) ?? form.rooms[0];
  return {
    setting: {
      window,
      fade: fadeOf(frame, window, { bottom: 30, arc: 6, rag: 20 }),
      quiet: quietOf(frame),
      finest: 2.5,
      madeFor: "dark",
    },
    focus: marked
      ? { x: (marked.from + marked.to) / 2, y: marked.y }
      : { x: x + w / 2, y: y + h / 2 },
    layers: () => [back, front],
    ...STILL,
  };
}

const surfaceAt = ({ window, surface }: TunnelsForm, x: number) =>
  surface + noise((x - window.x) / 120, 1.7) * 3.4;

/** The way down to each step: from the step before it, where that one was when this one started. */
function waysOf(form: TunnelsForm): Way[] {
  return form.rooms.map((room, index) => {
    const before = form.rooms[index - 1];
    if (!before) {
      return [
        [room.from, surfaceAt(form, room.from)],
        [room.from, room.y],
      ];
    }
    const at = clamp(room.from, before.from, before.to);
    const middle = (before.y + room.y) / 2;
    const aside: Way =
      at === room.from
        ? []
        : [
            [at, middle],
            [room.from, middle],
          ];
    return [[at, before.y], ...aside, [room.from, room.y]];
  });
}

/* The soil -------------------------------------------------------------------------------------- */

function drawSoil(lines: Lines, form: TunnelsForm, shafts: readonly Shaft[]): void {
  const { window, surface, rooms, high } = form;
  const { x: left, y: top, w, h } = window;
  const deep = top + h - surface;
  const columns = Math.ceil(w / STEP) + 3;
  const count = Math.ceil(deep / GAP) + 2;
  const xs = Float32Array.from({ length: columns }, (_, i) => left + (i - 1) * STEP);
  const stones = STONES.map(([sx, sy, size]) => ({
    x: left + sx * w,
    y: surface + sy * deep,
    size,
  })).filter((stone) => rooms.every((room) => farFrom(room, high, stone.x, stone.y) > 16));
  const restAt = (x: number, k: number) =>
    surfaceAt(form, x) + 2 + k * GAP + twice(noise, x / 130, k * 0.045 + 4) * 9 * smooth(0, 9, k);
  const rows: Float32Array[] = [];
  for (let k = 0; k <= count; k++) {
    // A line passes a tunnel on one side of it, so it never jumps from the roof to the floor.
    const sides = rooms.map((room) => (restAt((room.from + room.to) / 2, k) < room.y ? -1 : 1));
    const stoneSides = stones.map((stone) => (restAt(stone.x, k) < stone.y ? -1 : 1));
    rows.push(
      xs.map((x) => {
        const y = restAt(x, k);
        let push = 0;
        rooms.forEach((room, n) => {
          push += pushOf(room, high, x, y, sides[n] as number);
        });
        stones.forEach((stone, n) => {
          const past = (x - stone.x) / (stone.size * 1.7);
          if (Math.abs(past) > 2.6) return;
          const wish = y - stone.y;
          push +=
            pushAside(wish, stone.size * 0.86, stoneSides[n] as number) * Math.exp(-(past ** 2));
        });
        return y + push;
      }),
    );
  }
  for (let k = 0; k < count; k++) {
    const row = rows[k] as Float32Array;
    const own = chance(k, 121);
    const layer = noise(k * 0.19, 8.3);
    lines.begin("tone", "tone", { rank: k === 0 ? ALWAYS : rankOf(k) + 1, seed: own });
    for (let i = 0; i < columns; i++) {
      const [x, y] = [xs[i] as number, row[i] as number];
      const next = row[Math.min(columns - 1, i + 1)] as number;
      const slope = (next - (row[Math.max(0, i - 1)] as number)) / (2 * STEP);
      const [above, below] = [rows[k - 1]?.[i] ?? y - GAP, rows[k + 1]?.[i] as number];
      const gap = clamp((below - above) / 2, 0.1, 5) / Math.sqrt(1 + slope * slope);
      let near = 1e3;
      for (const room of rooms) near = Math.min(near, farFrom(room, high, x, y));
      let shaft = 1e3;
      for (const one of shafts) shaft = Math.min(shaft, farFromShaft(one, x, y) - high * 0.5 - 1.5);
      const rim = near < FAR ? Math.exp(-Math.max(0, near) / 13) : 0;
      for (const stone of stones) {
        const far = Math.hypot((x - stone.x) / 1.45, y - stone.y) - stone.size * 0.8;
        near = Math.min(near, far * 1.2);
      }
      const run = noise(x / 70 + own * 7, k * 0.8) + 0.45 * noise(x / 24, k * 1.3);
      const light = 0.4 + 0.13 * layer + 0.46 * rim + 0.07 * run;
      const start = -0.52 - 0.3 * layer;
      const stroke = mix(smooth(start, start + 0.62, run), 1, rim);
      lines.add(x, y, gap, light, stroke * smooth(0.2, 2.6, near) * smooth(0, 3, shaft));
    }
    lines.end();
  }
}

/** How far a line moves to pass something `high` tall on one side: -1 over it, 1 under it. */
const pushAside = (wish: number, high: number, side: number) =>
  (side * Math.sqrt(wish * wish + 4 * high * high) - wish) / 2;

function pushOf(room: Room, high: number, x: number, y: number, side: number): number {
  const wish = y - room.y;
  if (Math.abs(wish) > high * 9 + 12) return 0;
  const half = (room.to - room.from) / 2;
  const past = Math.abs(x - room.from - half) - half + high * 0.35;
  if (past > high * 2.8 + 6) return 0;
  return (
    pushAside(wish, high + 1.6, side) * Math.exp(-((Math.max(0, past) / (high * 1.05 + 2)) ** 2))
  );
}

/** The distance to the wall of a tunnel: a bar with round ends. */
function farFrom(room: Room, high: number, x: number, y: number): number {
  const dy = Math.abs(y - room.y);
  if (dy > FAR + high) return 1e3;
  const half = Math.max(0, (room.to - room.from) / 2 - high * 0.4);
  const dx = Math.max(0, Math.abs(x - (room.from + room.to) / 2) - half);
  return dx > FAR + high ? 1e3 : Math.sqrt(dx * dx + dy * dy) - high;
}

function farFromShaft([x0, y0, x1, y1]: Shaft, x: number, y: number): number {
  const dx = Math.max(Math.min(x0, x1) - x, 0, x - Math.max(x0, x1));
  if (dx > 24) return 1e3;
  const dy = Math.max(Math.min(y0, y1) - y, 0, y - Math.max(y0, y1));
  return Math.sqrt(dx * dx + dy * dy);
}

/* The run and the grass ------------------------------------------------------------------------- */

function drawRun(lines: Lines, { rooms, high }: TunnelsForm, ways: readonly Way[]): void {
  const thin = Math.min(1.5, 0.8 + high * 0.08);
  const wide = clamp(high * 0.44, 1.6, 4.6);
  rooms.forEach((room, index) => {
    const into: [number, number] = [Math.min(room.to, room.from + high), room.y];
    lines.begin("rule", "plain", { hold: 1 });
    for (const [x, y] of rounded([...(ways[index] as Way), into], high * 0.7)) {
      lines.add(x, y, thin, 1);
    }
    lines.end();
  });
  for (const room of rooms) {
    const full = wide * (room.marked ? 1.15 : 0.7);
    lines.begin("rule", room.marked ? "accent" : "plain", { hold: 1 });
    const [long, taper] = [room.to - room.from, Math.min(8, high)];
    for (const s of [0, 0.1, 0.3, 0.6, 1, 2]) {
      // Its two ends are points, at the exact start and end of the step.
      const at = Math.min(s * taper, long / 2);
      lines.add(room.from + at, room.y, Math.max(0.6, full * Math.sqrt(Math.min(1, s))), 1);
    }
    for (const s of [2, 1, 0.6, 0.3, 0.1, 0]) {
      const at = Math.min(s * taper, long / 2);
      lines.add(room.to - at, room.y, Math.max(0.6, full * Math.sqrt(Math.min(1, s))), 1);
    }
    lines.end();
  }
}

/** A way with round corners. Its two ends stay. */
function rounded(way: Way, radius: number): Way {
  return way.flatMap((corner, index) => {
    const [before, after] = [way[index - 1], way[index + 1]];
    if (!before || !after) return [corner];
    const [x, y] = corner;
    const toward = ([tx, ty]: [number, number]): [number, number] => {
      const long = Math.hypot(tx - x, ty - y);
      const part = long > 0 ? Math.min(0.5, radius / long) : 0;
      return [mix(x, tx, part), mix(y, ty, part)];
    };
    const [from, to] = [toward(before), toward(after)];
    return [0, 0.25, 0.5, 0.75, 1].map((t): [number, number] => [
      (1 - t) ** 2 * from[0] + 2 * t * (1 - t) * x + t * t * to[0],
      (1 - t) ** 2 * from[1] + 2 * t * (1 - t) * y + t * t * to[1],
    ]);
  });
}

function drawGrass(lines: Lines, form: TunnelsForm): void {
  const { window, rooms } = form;
  const hole = rooms[0]?.from ?? window.x - 50;
  for (let i = 0; i * 2.7 < window.w + 12; i++) {
    const x = window.x - 6 + i * 2.7 + (chance(i, 125) - 0.5) * 3;
    const clump = 0.5 + noise(x / 26, 3.3);
    if (chance(i, 126) > 0.35 + clump) continue;
    // No grass stands where the run goes into the ground.
    const free = smooth(3, 12, Math.abs(x - hole));
    const high = mix(5, 18, chance(i, 127) ** 1.5) * (0.5 + clump * 0.8) * free;
    if (high < 3) continue;
    const lean = (noise(x / 50, 9) * 0.8 + (chance(i, 128) - 0.5) * 0.8) * high;
    blade(lines, x, surfaceAt(form, x) + 2.5, high, lean, 1.5, "ink");
  }
}
