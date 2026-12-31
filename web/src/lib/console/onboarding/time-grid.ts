/** At most this many spaces between the lines of a time grid. */
const SPACES = 4;

/** The round times of a grid over a run, from zero, in ms: the last one is not after the end. */
export function timeGrid(durationMs: number): number[] {
  if (!(durationMs > 0)) return [0];
  const least = durationMs / SPACES;
  const power = 10 ** Math.floor(Math.log10(least));
  const step = [1, 2, 4, 5, 10].map((of) => of * power).find((size) => size >= least * 0.999);
  const size = step ?? 10 * power;
  return Array.from({ length: Math.floor(durationMs / size + 1e-9) + 1 }, (_, at) => at * size);
}
