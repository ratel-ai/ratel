/**
 * How often the member's open page asks for the agent's page commands while a run works
 * (`PageContext.tsx`). It asks fast at first, since a command usually comes in the first seconds
 * of a run, and slower the longer nothing comes: a run that thinks, or waits for an approval,
 * costs few asks. A command found, or a new run, starts it fast again. The slowest ask is still
 * well inside the run's wait for the page (`UI_TIMEOUT_MS`).
 */

export const PAGE_POLL_MS = 700;
export const PAGE_POLL_MAX_MS = 5_000;
const GROWTH = 1.5;

/** The wait before the next ask, after `idle` asks in a row that brought no command. */
export function pagePollDelay(idle: number): number {
  return Math.min(PAGE_POLL_MAX_MS, Math.round(PAGE_POLL_MS * GROWTH ** Math.max(0, idle)));
}
