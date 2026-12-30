import { outline } from "./stroke";

/** Runs as blades of grass: one for each run, as tall as its time, in the order of the card. */

export type BladesRun = { durationMs: number; failed: boolean };
export type BladesBox = { w: number; top: number; base: number; left: number; right: number };

export type Blade = {
  /** The middle of its foot, and how tall it stands. */
  x: number;
  tall: number;
  failed: boolean;
  path: string;
};

/** The least height of a run that took next to no time. */
const LEAST = 4;
const WIDEST = 13;

export function blades({ runs, box }: { runs: readonly BladesRun[]; box: BladesBox }): Blade[] {
  const { w, top, base, left, right } = box;
  const longest = Math.max(1, ...runs.map((run) => run.durationMs));
  const gap = (w - left - right) / Math.max(1, runs.length);
  const foot = Math.min(WIDEST, gap * 0.34);
  return runs.map(({ durationMs, failed }, index) => {
    const x = left + gap * (index + 0.5);
    const tall = Math.max(LEAST, (durationMs / longest) * (base - top));
    const lean = Math.sin(index * 2.4 + 0.6) * Math.min(gap * 0.32, tall * 0.2);
    const path = outline(
      Array.from({ length: 15 }, (_, j) => {
        const t = j / 14;
        return { x: x + lean * t * t, y: base - tall * t, w: foot * (1 - t) ** 0.8 + 0.4 };
      }),
    );
    return { x, tall, failed, path };
  });
}
