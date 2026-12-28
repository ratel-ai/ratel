import { clamp } from "./collections";
import { soft } from "./motion";

/**
 * The entrance of the map, in seconds: the grid appears, the plates come up, the blocks come down
 * on them from the back to the front, the lines grow from the callers to the last systems, and the
 * names appear. After `ENTRANCE` nothing of it is left.
 */
export const ENTRANCE = 1.75;

const GRID = 0.6;
const PLATE = { from: 0.05, step: 0.1, time: 0.6, rise: 10 } as const;
const BLOCK = { from: 0.3, all: 0.62, time: 0.46, fall: 12 } as const;
const LINE = { after: 0.24, time: 0.62, last: 1.6 } as const;
const NAME = { after: 0.2, time: 0.42 } as const;
/** All plates start in this time, however many there are. */
const PLATES = 0.3;

export interface Entrance {
  grid(age: number): number;
  /** How clear a plate is, and how far it is under its place, in px. */
  plate(id: string, age: number): { show: number; sink: number };
  /** How clear a block is, and how high it is above its place, in px. */
  block(id: string, age: number): { show: number; high: number };
  /** How much of a line is there. */
  line(from: string, to: string, age: number): number;
  name(id: string, age: number): number;
  dots(age: number): number;
}

/** `blocks` are in their order from the back to the front, `plates` from the left to the right. */
export function entranceOf(blocks: readonly string[], plates: readonly string[]): Entrance {
  const share = new Map(blocks.map((id, at) => [id, at / Math.max(1, blocks.length - 1)]));
  const starts = (id: string) => BLOCK.from + BLOCK.all * (share.get(id) ?? 0);
  const step = Math.min(PLATE.step, PLATES / Math.max(1, plates.length));
  return {
    grid: (age) => soft(age, 0, GRID),
    plate(id, age) {
      const show = soft(age, PLATE.from + step * plates.indexOf(id), PLATE.time);
      return { show, sink: PLATE.rise * (1 - show) };
    },
    block(id, age) {
      const show = soft(age, starts(id), BLOCK.time);
      return { show: clamp(show * 1.6), high: BLOCK.fall * (1 - show) };
    },
    line(from, to, age) {
      const start = Math.max(
        starts(from) + LINE.after,
        Math.min(starts(to), LINE.last - LINE.time),
      );
      return soft(age, Math.min(start, ENTRANCE - LINE.time), LINE.time);
    },
    name: (id, age) => soft(age, starts(id) + NAME.after, NAME.time),
    dots: (age) => soft(age, ENTRANCE - 0.2, 0.8),
  };
}
