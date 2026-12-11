/**
 * The two halves of a window, by rank in time: the earlier half of the items, then the later.
 * A split at the median time would put every item that shares it in the later half, so a batch
 * stored at one time would leave the earlier half empty. With an odd count the later half has
 * one more.
 */
export function halvesByRank<T>(items: readonly T[], at: (item: T) => number): [T[], T[]] {
  const ordered = [...items].sort((a, b) => at(a) - at(b));
  const middle = Math.floor(ordered.length / 2);
  return [ordered.slice(0, middle), ordered.slice(middle)];
}
