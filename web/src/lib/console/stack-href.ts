/**
 * The href that makes `next`'s change on top of `pushed`, the page a navigation still loading
 * goes to. `next` was built from the page on screen (`current`), so on its own it would undo the
 * change that `pushed` made: removing a second filter chip would bring the first one back.
 */
export function stackHref(current: string, pushed: string, next: string): string {
  const base = "http://x";
  const from = new URL(current, base).searchParams;
  const to = new URL(next, base);
  const params = new URL(pushed, base).searchParams;
  for (const key of new Set([...from.keys(), ...to.searchParams.keys()])) {
    const value = to.searchParams.get(key);
    if (value === null) params.delete(key);
    else if (value !== from.get(key)) params.set(key, value);
  }
  const query = params.toString();
  return query ? `${to.pathname}?${query}` : to.pathname;
}
