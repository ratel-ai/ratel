/**
 * The defer presets (D26): one hour, tomorrow 09:00, next Monday 09:00 in the member's time zone,
 * or a custom date and time. Pure: the caller gives the clock and the time zone.
 */

export type DeferPreset = "1h" | "tomorrow_9" | "next_monday_9" | "custom";

export const DEFER_PRESETS: readonly DeferPreset[] = [
  "1h",
  "tomorrow_9",
  "next_monday_9",
  "custom",
];

const HOUR_MS = 3_600_000;
const MORNING_HOUR = 9;

export type DeferResult = { ok: true; until: Date } | { ok: false; error: string };

/** When a deferred card comes back. */
export function deferUntil(input: {
  preset: DeferPreset;
  now: Date;
  /** An IANA time zone; UTC when absent. */
  timeZone?: string;
  /** For `custom`: the moment, as an ISO date and time. */
  until?: string;
}): DeferResult {
  const timeZone = input.timeZone ?? "UTC";
  if (!validTimeZone(timeZone)) return { ok: false, error: `${timeZone} is not a time zone.` };
  switch (input.preset) {
    case "1h":
      return { ok: true, until: new Date(input.now.getTime() + HOUR_MS) };
    case "tomorrow_9":
      return { ok: true, until: morningAfter(input.now, timeZone, 1) };
    case "next_monday_9": {
      const weekday = wallTime(input.now, timeZone).weekday;
      // Monday is 1; a Monday goes to the Monday after.
      const days = (8 - weekday) % 7 || 7;
      return { ok: true, until: morningAfter(input.now, timeZone, days) };
    }
    case "custom": {
      const until = input.until ? new Date(input.until) : null;
      if (!until || Number.isNaN(until.getTime())) {
        return { ok: false, error: "Give the date and time to defer to." };
      }
      if (until <= input.now) return { ok: false, error: "Pick a time in the future." };
      return { ok: true, until };
    }
  }
}

/** 09:00 on the day `days` after today, in the time zone. */
function morningAfter(now: Date, timeZone: string, days: number): Date {
  const today = wallTime(now, timeZone);
  const target = Date.UTC(today.year, today.month - 1, today.day + days, MORNING_HOUR);
  return fromWallTime(target, timeZone);
}

/** A wall time (written as if it were UTC) in the time zone, as the real moment. */
function fromWallTime(wallAsUtc: number, timeZone: string): Date {
  let moment = wallAsUtc - offsetAt(new Date(wallAsUtc), timeZone);
  // Once more at the result, for a change of offset (daylight saving) between the two.
  moment = wallAsUtc - offsetAt(new Date(moment), timeZone);
  return new Date(moment);
}

/** How far the time zone's wall clock is ahead of UTC at a moment, in ms. */
function offsetAt(moment: Date, timeZone: string): number {
  const wall = wallTime(moment, timeZone);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  return asUtc - Math.floor(moment.getTime() / 1000) * 1000;
}

function wallTime(moment: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    weekday: "short",
  }).formatToParts(moment);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? "";
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return {
    year: Number(part("year")),
    month: Number(part("month")),
    day: Number(part("day")),
    hour: Number(part("hour")),
    minute: Number(part("minute")),
    second: Number(part("second")),
    weekday: weekdays.indexOf(part("weekday")),
  };
}

function validTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}
