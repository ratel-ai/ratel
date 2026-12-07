/**
 * The windows of the high-volume sources: fixed, aligned to the epoch, so two collects that see
 * the same window give it the same start and the same dedupe key.
 */

/** The length of one aggregate window. */
export const WINDOW_MS = 15 * 60_000;

export type Window = { start: Date; end: Date };

/** The whole windows that end in (since, now]: the open window is never one of them. */
export function closedWindows(since: Date, now: Date, size = WINDOW_MS): Window[] {
  const first = Math.ceil(since.getTime() / size) * size;
  const windows: Window[] = [];
  for (let start = first; start + size <= now.getTime(); start += size) {
    windows.push({ start: new Date(start), end: new Date(start + size) });
  }
  return windows;
}

/** The start of the window that holds `at`. */
export function windowStart(at: Date, size = WINDOW_MS): Date {
  return new Date(Math.floor(at.getTime() / size) * size);
}
