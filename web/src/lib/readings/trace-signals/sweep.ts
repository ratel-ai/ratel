import { TURN_IDLE_CLOSE_MS } from "@/lib/ledger/constants";
import { dueProjectsInRotation } from "@/lib/readings/match-quality/sweep";
import { SMALL_PART_FACTOR } from "@/lib/readings/trace-signals/coverage";
import { FIRST_READING_FLOOR } from "@/lib/readings/trace-signals/view";

/**
 * The daily signal sweep's policy, pure: whose turn it is. The drain step
 * around it (`sweep-service.ts`) does the I/O and the flag checks.
 *
 * Rotation reuses match quality's `dueProjectsInRotation` (least recently run
 * first, capped), with three adjustments made to the "last run" clock first:
 * - a live run (queued or running) counts as run when it started, so a fresh
 *   one keeps the project from being enqueued twice while one a crashed job
 *   left behind ages out instead of pinning the project forever (the sweep
 *   also reaps live runs past the stale threshold before it reads this);
 * - a completed run that read fewer turns than the first-reading floor, or
 *   that was a first reading (`first_build`, or the `full_reading` queued
 *   seconds after it), is due again once every turn
 *   open at the time has had its idle window to close (`THIN_RUN_RETRY_MS`)
 *   rather than a day later. The first reading lands as soon as the floor's
 *   worth of turns has closed, often while a first burst of traffic is still
 *   open; this one follow-up reads that burst in full, and from then on the
 *   project is on the daily rotation. The follow-up needs a turn that closed
 *   after the run (`closedSince`, by receipt time): a quiet project under the floor is read
 *   daily, not every 35 minutes for the same handful of turns;
 * - a completed run the traffic has outgrown is due again after
 *   `GROWTH_READ_GAP_MS`: its window now holds at least twice the closed turns
 *   it held then. The gap is the limit per project, at most six readings in 24
 *   hours, the daily one included; a project at a steady pace never doubles a
 *   window in a day, so it stays on the daily rotation.
 */

export const SIGNAL_RUN_INTERVAL_MS = 24 * 60 * 60_000;
/**
 * How soon a thin run or a first reading is repeated: the idle-close window
 * (after which every turn open at the run has closed) plus five minutes for
 * the drain to have built them.
 */
export const THIN_RUN_RETRY_MS = TURN_IDLE_CLOSE_MS + 5 * 60_000;
/**
 * How long before a run an event may have been received and still have its
 * turn close after it. An idle turn closes `TURN_IDLE_CLOSE_MS` after its
 * last event arrived, and the cron's build closes it within minutes of that;
 * ten minutes covers the lag.
 */
export const CLOSED_SINCE_SLACK_MS = TURN_IDLE_CLOSE_MS + 10 * 60_000;
/** The least time between a reading and the one its project's growth asks for. */
export const GROWTH_READ_GAP_MS = 4 * 60 * 60_000;
/**
 * A reading is outgrown when its window holds this many times the turns it held then: the
 * point where the page says that it covers a small part of the runs.
 */
export const GROWTH_FACTOR = SMALL_PART_FACTOR;
/**
 * When the growth count runs: past the gap, the first `GROWTH_CHECK_SPAN_MS`
 * of each `GROWTH_CHECK_EVERY_MS`. The sweep ticks each minute and a count reads up to
 * twice the last reading's index entries, so it runs on a sixth of the ticks. The span is
 * wider than a tick so that a late drain still meets it.
 */
export const GROWTH_CHECK_EVERY_MS = 60 * 60_000;
export const GROWTH_CHECK_SPAN_MS = 10 * 60_000;
/** Runs one tick may enqueue. */
export const MAX_SIGNAL_RUNS_PER_TICK = 10;
/** Due projects one tick looks at (flag checks are per project). */
export const MAX_SIGNAL_PROJECTS_SCANNED = MAX_SIGNAL_RUNS_PER_TICK * 4;
/** A project is a candidate when it has closed turns this recent. */
export const SWEEP_CANDIDATE_DAYS = 30;

export interface LatestRun {
  /** The run's row, for the growth count; a run without one is never counted. */
  id?: string;
  at: Date;
  /** When a live run actually started; `at` (its creation) when unknown. */
  startedAt?: Date | null;
  status: string;
  turnsScanned: number;
  /** What started the run; `first_build` and `full_reading` mark a first reading. */
  trigger?: string;
}

/**
 * Whether turns may have closed since the run: an event was built into turns
 * that arrived within the idle window before it, or after it. Receipt time,
 * not event time, so a late relay or an import of old runs still counts, and
 * a client clock set in the future does not keep the retry going. Unknown
 * (no candidate fact) counts as yes, so a caller that does not say keeps the
 * old behaviour.
 */
export function closedSince(run: Pick<LatestRun, "at">, builtThrough: Date | undefined): boolean {
  if (builtThrough === undefined) return true;
  return builtThrough.getTime() > run.at.getTime() - CLOSED_SINCE_SLACK_MS;
}

/** A completed run that is followed up as soon as the turns open at the time have closed. */
function isFollowedUp(run: LatestRun, floor: number): boolean {
  return (
    run.status === "completed" &&
    (run.turnsScanned < floor || run.trigger === "first_build" || run.trigger === "full_reading")
  );
}

/**
 * The latest runs whose window is worth counting on this tick: completed, past the gap and
 * inside the day, with turns closed since, and not already followed up.
 */
export function growthChecks(
  candidates: readonly string[],
  latest: ReadonlyMap<string, LatestRun>,
  now: Date,
  opts: { floor?: number; builtThrough?: ReadonlyMap<string, Date> } = {},
): string[] {
  return candidates.flatMap((projectId) => {
    const run = latest.get(projectId);
    if (!run?.id || run.status !== "completed") return [];
    if (isFollowedUp(run, opts.floor ?? FIRST_READING_FLOOR)) return [];
    const age = now.getTime() - run.at.getTime();
    if (age < GROWTH_READ_GAP_MS || age >= SIGNAL_RUN_INTERVAL_MS) return [];
    if ((age - GROWTH_READ_GAP_MS) % GROWTH_CHECK_EVERY_MS >= GROWTH_CHECK_SPAN_MS) return [];
    return closedSince(run, opts.builtThrough?.get(projectId)) ? [run.id] : [];
  });
}

/** The effective "last run" time per project the rotation compares against. */
export function effectiveLastRunAt(
  latest: ReadonlyMap<string, LatestRun>,
  now: Date,
  floor: number = FIRST_READING_FLOOR,
  builtThrough: ReadonlyMap<string, Date> = new Map(),
  outgrown: ReadonlySet<string> = new Set(),
): Map<string, Date> {
  const out = new Map<string, Date>();
  for (const [projectId, run] of latest) {
    if (run.status === "queued" || run.status === "running") {
      const started = run.startedAt ?? run.at;
      out.set(projectId, started.getTime() > now.getTime() ? now : started);
    } else if (isFollowedUp(run, floor) && closedSince(run, builtThrough.get(projectId))) {
      out.set(projectId, new Date(run.at.getTime() - (SIGNAL_RUN_INTERVAL_MS - THIN_RUN_RETRY_MS)));
    } else if (outgrown.has(projectId)) {
      out.set(
        projectId,
        new Date(run.at.getTime() - (SIGNAL_RUN_INTERVAL_MS - GROWTH_READ_GAP_MS)),
      );
    } else {
      out.set(projectId, run.at);
    }
  }
  return out;
}

/** Candidates due a run, least recently run first, capped at the scan limit. */
export function dueSignalProjects(
  candidates: readonly string[],
  latest: ReadonlyMap<string, LatestRun>,
  now: Date,
  opts: {
    cap?: number;
    floor?: number;
    builtThrough?: ReadonlyMap<string, Date>;
    /** Projects whose latest run the traffic has outgrown (`growthChecks`, then a count). */
    outgrown?: ReadonlySet<string>;
  } = {},
): string[] {
  return dueProjectsInRotation(
    candidates,
    effectiveLastRunAt(latest, now, opts.floor, opts.builtThrough, opts.outgrown),
    now,
    {
      intervalMs: SIGNAL_RUN_INTERVAL_MS,
      cap: opts.cap ?? MAX_SIGNAL_PROJECTS_SCANNED,
    },
  );
}

export interface SignalSweepResult {
  projectsScanned: number;
  runsEnqueued: number;
  skipped: boolean;
}

export const IDLE_SIGNAL_SWEEP: SignalSweepResult = {
  projectsScanned: 0,
  runsEnqueued: 0,
  skipped: true,
};
