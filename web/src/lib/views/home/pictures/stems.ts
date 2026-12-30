/**
 * Some runs as stems: one for each run, in the order of the card, with a disc on top. The middle of
 * the disc stands at the time of the run, from zero.
 */

/** `startedAt` is an ISO time; without it, the order of the runs is all that is known. */
export type StemsRun = { durationMs: number; failed: boolean; startedAt?: string };
export type StemsBox = { w: number; top: number; base: number; left: number; right: number };

export type Stem = {
  /** The middle of the disc. */
  x: number;
  y: number;
  failed: boolean;
};

/** The disc of the ring of a test, or a smaller one when the runs are many. */
const WIDEST = 9;

export function stems({ runs, box }: { runs: readonly StemsRun[]; box: StemsBox }): {
  disc: number;
  stems: Stem[];
} {
  const { w, base, left, right } = box;
  const gap = (w - left - right) / Math.max(1, runs.length);
  const disc = Math.min(WIDEST, gap * 0.36);
  const top = box.top + disc;
  const longest = Math.max(1, ...runs.map((run) => run.durationMs));
  return {
    disc,
    stems: runs.map(({ durationMs, failed }, index) => ({
      x: left + gap * (index + 0.5),
      y: base - (durationMs / longest) * (base - top),
      failed,
    })),
  };
}
