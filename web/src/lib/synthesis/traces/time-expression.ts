/**
 * The time picker's From and To (RTL-25), read as Grafana reads them, always in UTC:
 * - relative: `now`, then any number of `+n<unit>` or `-n<unit>`, then an optional `/<unit>`
 *   that rounds to the start of that period (or, as a To, to its end);
 * - absolute: `YYYY-MM-DD`, `YYYY-MM-DD HH:mm`, `YYYY-MM-DD HH:mm:ss`, or an ISO instant.
 * Units: `s`, `m`, `h`, `d`, `w` (weeks start on Monday), `M` (months), `y`.
 * Pure, so the picker (a client component) and the pages read the same times.
 */

type Unit = "s" | "m" | "h" | "d" | "w" | "M" | "y";

const RELATIVE = /^now((?:[+-]\d+[smhdwMy])*)(?:\/([smhdwMy]))?$/;
const STEP = /([+-])(\d+)([smhdwMy])/g;
const ABSOLUTE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const UNIT_MS: Readonly<Partial<Record<Unit, number>>> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 7 * 86_400_000,
};

/**
 * The instant a From or To names, or null when it names none. `roundUp`: a To, whose rounding
 * goes to the end of the period (which is out of the range, as every range's end is).
 */
export function parseTimeExpression(
  text: string,
  now: Date,
  { roundUp = false }: { roundUp?: boolean } = {},
): Date | null {
  const value = text.trim();
  const relative = RELATIVE.exec(value);
  if (relative)
    return validInstant(
      relativeInstant(relative[1] ?? "", relative[2] as Unit | undefined, now, roundUp),
    );
  if (ISO_INSTANT.test(value)) {
    const at = new Date(value);
    return Number.isNaN(at.getTime()) ? null : at;
  }
  return absoluteInstant(value);
}

/** Whether a From or To is relative to now (and a valid one). */
export function isRelativeExpression(text: string): boolean {
  return RELATIVE.test(text.trim());
}

/** An instant as the fields write it: `YYYY-MM-DD HH:mm:ss`, in UTC. */
export function formatAbsoluteInput(at: Date): string {
  return at.toISOString().slice(0, 19).replace("T", " ");
}

/** Null for an instant past what a date holds (`now-999999999d`). */
function validInstant(at: Date): Date | null {
  return Number.isNaN(at.getTime()) ? null : at;
}

function relativeInstant(
  steps: string,
  rounding: Unit | undefined,
  now: Date,
  roundUp: boolean,
): Date {
  let at = new Date(now.getTime());
  for (const [, sign, amount, unit] of steps.matchAll(STEP))
    at = shift(at, (sign === "-" ? -1 : 1) * Number(amount), unit as Unit);
  if (!rounding) return at;
  const start = startOf(at, rounding);
  return roundUp ? shift(start, 1, rounding) : start;
}

function shift(at: Date, amount: number, unit: Unit): Date {
  const fixed = UNIT_MS[unit];
  if (fixed) return new Date(at.getTime() + amount * fixed);
  // Months and years land on the same day, or on the last day of a shorter month (as Grafana).
  const months = unit === "M" ? amount : amount * 12;
  const target = at.getUTCMonth() + months;
  const year = at.getUTCFullYear() + Math.floor(target / 12);
  const month = ((target % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      year,
      month,
      Math.min(at.getUTCDate(), lastDay),
      at.getUTCHours(),
      at.getUTCMinutes(),
      at.getUTCSeconds(),
      at.getUTCMilliseconds(),
    ),
  );
}

function startOf(at: Date, unit: Unit): Date {
  const y = at.getUTCFullYear();
  const mo = at.getUTCMonth();
  const d = at.getUTCDate();
  switch (unit) {
    case "s":
      return new Date(Math.floor(at.getTime() / 1_000) * 1_000);
    case "m":
      return new Date(Math.floor(at.getTime() / 60_000) * 60_000);
    case "h":
      return new Date(Date.UTC(y, mo, d, at.getUTCHours()));
    case "d":
      return new Date(Date.UTC(y, mo, d));
    case "w":
      // Monday is the first day of the week (ISO 8601).
      return new Date(Date.UTC(y, mo, d - ((at.getUTCDay() + 6) % 7)));
    case "M":
      return new Date(Date.UTC(y, mo, 1));
    case "y":
      return new Date(Date.UTC(y, 0, 1));
  }
}

function absoluteInstant(value: string): Date | null {
  const match = ABSOLUTE.exec(value);
  if (!match) return null;
  const [, y, mo, d, h = "00", mi = "00", s = "00"] = match;
  const parts = [y, mo, d, h, mi, s].map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const at = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], parts[3], parts[4], parts[5]));
  // A date that rolls over (Feb 30, hour 25) is not a date.
  const valid =
    at.getUTCFullYear() === parts[0] &&
    at.getUTCMonth() === parts[1] - 1 &&
    at.getUTCDate() === parts[2] &&
    at.getUTCHours() === parts[3] &&
    at.getUTCMinutes() === parts[4] &&
    at.getUTCSeconds() === parts[5];
  return valid ? at : null;
}
