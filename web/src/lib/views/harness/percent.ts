/** A rate as a whole percent, for a sentence. Pure. */
export function fmtPercent(rate: number | null): string {
  return rate === null ? "no data" : `${Math.round(rate * 100)}%`;
}
