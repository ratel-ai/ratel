import { Cron } from "croner";

/**
 * The schedule of a `periodic` routine: a five-field cron in an IANA time zone. The drain step
 * enqueues a routine when its `nextRunAt` slot is due, then moves `nextRunAt` to the first slot
 * after now: slots missed while the worker was down give one run, not a burst.
 */

/** The shortest time between two runs of one routine. */
export const MIN_INTERVAL_MS = 15 * 60_000;

/** How many coming slots `checkSchedule` measures for the shortest interval. */
const INTERVAL_SAMPLES = 6;

export type ScheduleCheck = { ok: true } | { ok: false; error: string };

/** Whether a cron and a time zone make a valid schedule, with runs at least 15 minutes apart. */
export function checkSchedule(schedule: string, timeZone: string, now: Date): ScheduleCheck {
  if (schedule.trim().split(/\s+/).length !== 5) {
    return { ok: false, error: "A schedule is a cron of five fields, as `0 9 * * 1`." };
  }
  if (!validTimeZone(timeZone)) return { ok: false, error: `${timeZone} is not a time zone.` };
  let cron: Cron;
  try {
    cron = cronOf(schedule, timeZone);
  } catch {
    return { ok: false, error: `${schedule} is not a valid cron.` };
  }
  const slots = cron.nextRuns(INTERVAL_SAMPLES, now);
  if (slots.length === 0) return { ok: false, error: "The schedule never runs." };
  for (let i = 1; i < slots.length; i += 1) {
    if (slots[i].getTime() - slots[i - 1].getTime() < MIN_INTERVAL_MS) {
      return { ok: false, error: "A routine runs at most every 15 minutes." };
    }
  }
  return { ok: true };
}

/** The first slot of the schedule strictly after `after`, or null when it never runs again. */
export function nextSlot(schedule: string, timeZone: string, after: Date): Date | null {
  return cronOf(schedule, timeZone).nextRun(after);
}

function cronOf(schedule: string, timeZone: string): Cron {
  return new Cron(schedule.trim(), { timezone: timeZone, paused: true });
}

function validTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}
