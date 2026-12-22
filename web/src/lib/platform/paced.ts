import { setImmediate as nextTurn } from "node:timers/promises";

/**
 * Long computations in a process that also serves other work. A computation is written as steps: a
 * generator that yields wherever it may stop for a moment. {@link runNow} runs the steps at once;
 * {@link runPaced} lets the event loop turn between them, so a job of many seconds does not freeze
 * the process: while a process is frozen no connection opens, no query is answered and no batch is
 * stored. Both run the same steps, so both give the same result.
 *
 * Steps must work on data that nothing else changes: other code runs between them.
 */
export type Steps<T> = Generator<void, T, void>;

/** How long a paced computation runs before it lets other work go first. */
export const PACE_SLICE_MS = 20;

export interface PaceOptions {
  sliceMs?: number;
  now?: () => number;
  pause?: () => Promise<unknown>;
}

/** Runs the steps to the end without a pause. */
export function runNow<T>(steps: Steps<T>): T {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** Runs the steps to the end, and lets the event loop turn each time `sliceMs` have passed. */
export async function runPaced<T>(
  steps: Steps<T>,
  { sliceMs = PACE_SLICE_MS, now = () => performance.now(), pause = nextTurn }: PaceOptions = {},
): Promise<T> {
  let sliceStart = now();
  let step = steps.next();
  while (!step.done) {
    if (now() - sliceStart >= sliceMs) {
      await pause();
      sliceStart = now();
    }
    step = steps.next();
  }
  return step.value;
}
