/**
 * What each browser says when a fetch finds no network. The whole message must match: a failed
 * `import()` starts with the same words, and it is a stale build (`stale-build.ts`).
 */
const NETWORK_MESSAGES: ReadonlySet<string> = new Set([
  "Failed to fetch", // Chromium
  "network error", // Chromium, when the answer is cut off
  "Load failed", // Safari
  "The network connection was lost.", // Safari
  "The Internet connection appears to be offline.", // Safari
  "NetworkError when attempting to fetch resource.", // Firefox
]);

/** What an action a person starts says when its request did not get through. */
export const UNREACHABLE = "Could not reach the server. Check your connection and try again.";

/**
 * A read the page makes by itself (a poll, a read on mount, a refresh after an event). Answers null
 * when the network is gone: the page keeps what it shows and the next tick reads again. Every
 * other error is thrown on, so a real fault is still reported and a stale build still reloads.
 * Not for what a person starts: that goes through `orUnreachable`.
 */
export async function backgroundRead<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (isNetworkError(error)) return null;
    throw error;
  }
}

/**
 * An action a person starts: a lost network is a refusal with words to show. Every other error is
 * thrown on.
 */
export async function orUnreachable<T>(
  action: () => Promise<T>,
): Promise<T | { ok: false; error: string }> {
  try {
    return await action();
  } catch (error) {
    if (isNetworkError(error)) return { ok: false, error: UNREACHABLE };
    throw error;
  }
}

/** True when a fetch, or a server action, failed because the browser could not reach the server. */
export function isNetworkError(error: unknown): boolean {
  return error instanceof TypeError && NETWORK_MESSAGES.has(error.message);
}
