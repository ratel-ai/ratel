/**
 * The tries of the VM provider that failed in a row for an eval run. The run keeps them, not the
 * trial: an outage stops each trial of the run, and a run can have thousands of them.
 */
export type Outage = {
  /** Failures at the same time count as one: the trials of a run wait for one VM. */
  failures: number;
  failedAt: Date;
};

/**
 * After this many failures the trials that did not start end. The pauses between them take 28
 * minutes, about as long as a VM start budget holds a trial back (`MAX_START_WAIT_MS`).
 */
export const MAX_PROVIDER_FAILURES = 10;
const FIRST_PAUSE_MS = 15_000;
/** The longest pause: a run goes on this soon after a long outage ends. */
const LONGEST_PAUSE_MS = 5 * 60_000;

/**
 * When a run may try the provider again. The pause doubles with each failure: a try can use a unit
 * of the VM start budgets that all projects share.
 */
export function nextTryAt({ failures, failedAt }: Outage): Date {
  const pause = Math.min(FIRST_PAUSE_MS * 2 ** (failures - 1), LONGEST_PAUSE_MS);
  return new Date(failedAt.getTime() + pause);
}

/** The outage with one more failure, or null when the failure is a part of the last one. */
export function withFailure(outage: Outage | null, at: Date): Outage | null {
  if (!outage) return { failures: 1, failedAt: at };
  return at < nextTryAt(outage) ? null : { failures: outage.failures + 1, failedAt: at };
}
