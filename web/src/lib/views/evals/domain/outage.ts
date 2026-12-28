/**
 * The time in which the VM provider starts no machine for an eval run. The run keeps it, not the
 * trial: an outage stops each trial of the run, and a run can have thousands of them.
 */
export type Outage = {
  /** The first failure since the last trial that got a machine. */
  since: Date;
  /** The start of the last try, or its failure. */
  triedAt: Date;
};

/** The first new try comes this long after a failure. */
const FIRST_PAUSE_MS = 15_000;
/** The longest time between two tries: a run goes on this soon after a long outage ends. */
const LONGEST_PAUSE_MS = 5 * 60_000;

/**
 * When a run may try the provider again: after as long as the outage has lasted, so each pause is
 * two times the one before it. A try can use a unit of the VM start budgets that all projects share,
 * and an outage of half an hour takes about 11 tries.
 */
export function nextTryAt({ since, triedAt }: Outage): Date {
  const lasted = triedAt.getTime() - since.getTime();
  const pause = Math.min(Math.max(lasted, FIRST_PAUSE_MS), LONGEST_PAUSE_MS);
  return new Date(triedAt.getTime() + pause);
}
