import { clamp, type StrokePoint, smooth, swell } from "./stroke";

/**
 * A run as a tunnel in the ground. Each step is a level stretch: it starts at the step's offset, is
 * as long as its time, and lies one level under the step before it. A thin shaft goes down to it.
 * The lines of the ground bend around the stretches.
 */

export type TunnelStep = {
  /** Shares of the run's time, from 0 to 1. */
  from: number;
  to: number;
  /** The step that the picture is about. */
  marked: boolean;
};

export type TunnelBox = { w: number; top: number; floor: number; left: number; right: number };

export type Tunnel = {
  rooms: { x: number; to: number; y: number; marked: boolean }[];
  /** From one level to the next, as points of a line. */
  shafts: [number, number][][];
  ground: string;
};

/** The least length of a step that took next to no time: it still shows. */
const LEAST = 3;
const LINES = 16;
const COLUMNS = 130;
const BLEED = 4;

export function tunnel({ steps, box }: { steps: readonly TunnelStep[]; box: TunnelBox }): Tunnel {
  const { w, top, floor, left, right } = box;
  const wide = w - left - right;
  const first = top + (steps.length > 1 ? 14 : (floor - top) * 0.42);
  const deep = steps.length > 1 ? Math.min(24, (floor - 16 - first) / (steps.length - 1)) : 0;
  const rooms = steps.map((step, index) => {
    const from = left + clamp(step.from) * wide;
    const to = Math.max(from + LEAST, left + clamp(step.to) * wide);
    return { x: from, to, y: first + index * deep, marked: step.marked };
  });
  const shafts = rooms.map((room, index): [number, number][] => {
    const before = rooms[index - 1];
    if (!before)
      return [
        [room.x, top],
        [room.x, room.y],
      ];
    // From the step before it, where that one was when this one started.
    const at = clamp(room.x, before.x, before.to);
    const middle = (before.y + room.y) / 2;
    return at === room.x
      ? [
          [at, before.y],
          [at, room.y],
        ]
      : [
          [at, before.y],
          [at, middle],
          [room.x, middle],
          [room.x, room.y],
        ];
  });
  return { rooms, shafts, ground: ground(rooms, box) };
}

function ground(rooms: Tunnel["rooms"], { w, top, floor }: TunnelBox): string {
  let path = "";
  for (let k = 0; k <= LINES; k++) {
    const rest = top + ((floor - top) * k) / LINES;
    const end = 1 - smooth(0.68, 1.04, k / LINES);
    const points = Array.from({ length: COLUMNS }, (_, i): StrokePoint => {
      const x = -BLEED + (i / (COLUMNS - 1)) * (w + 2 * BLEED);
      let [push, near] = [0, 0];
      for (const room of rooms) {
        const dx = x < room.x ? room.x - x : x > room.to ? x - room.to : 0;
        const dy = rest - room.y;
        const reach = Math.exp(-((dx / 16) ** 2)) * Math.exp(-((dy / 13) ** 2));
        push += (dy >= 0 ? 1 : -1) * 5.6 * reach;
        near = Math.max(near, reach);
      }
      const wave = Math.sin(x / 47 + k * 1.7) * 1.4 + Math.sin(x / 19 + k * 0.9) * 0.5;
      const broken = smooth(
        -1.1,
        0.7,
        Math.sin(x / 58 + k * 2.3) + 0.6 * Math.sin(x / 23 - k * 1.1),
      );
      const width = k === 0 ? 1.7 : (0.25 + 0.75 * broken + 1.1 * near) * (0.15 + 0.85 * end);
      return { x, y: rest + wave * (k === 0 ? 0.3 : 1) + (k === 0 ? 0 : push), w: width };
    });
    path += swell(points);
  }
  return path;
}
