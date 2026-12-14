/**
 * The time picker's calendar (RTL-25): a month as whole weeks from Monday, in UTC, and the
 * field text a picked day gives. Pure, so it is tested without a browser.
 */

/** One day of the grid: its `YYYY-MM-DD`, and whether it is in the month shown. */
export interface CalendarDay {
  day: string;
  inMonth: boolean;
}

const DAY_MS = 86_400_000;
const FIELD_DAY = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}(?::\d{2})?))?/;
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** The weeks of a month (`YYYY-MM`), Monday first, with the days before and after it. */
export function monthGrid(month: string): CalendarDay[][] {
  const [year, index] = parts(month);
  const first = Date.UTC(year, index, 1);
  const last = Date.UTC(year, index + 1, 0);
  const start = first - ((new Date(first).getUTCDay() + 6) % 7) * DAY_MS;
  const end = last + ((7 - new Date(last).getUTCDay()) % 7) * DAY_MS;
  const weeks: CalendarDay[][] = [];
  for (let at = start; at <= end; at += DAY_MS) {
    if ((at - start) % (7 * DAY_MS) === 0) weeks.push([]);
    const day = new Date(at).toISOString().slice(0, 10);
    weeks.at(-1)?.push({ day, inMonth: day.slice(0, 7) === month });
  }
  return weeks;
}

/** The month `amount` months away. */
export function addMonths(month: string, amount: number): string {
  const [year, index] = parts(month);
  return new Date(Date.UTC(year, index + amount, 1)).toISOString().slice(0, 7);
}

/** "December 2026". */
export function monthLabel(month: string): string {
  const [year, index] = parts(month);
  return `${MONTHS[index]} ${year}`;
}

/** The day a field's text names, when it is an absolute time. */
export function dayInput(text: string): string | null {
  return FIELD_DAY.exec(text.trim())?.[1] ?? null;
}

/**
 * The field's text with another day. A From keeps its time (a relative one starts the day). A To
 * (`end`) ends that day: the next day at midnight, as the end of a range is not included.
 */
export function withDay(
  text: string,
  day: string,
  { end = false }: { end?: boolean } = {},
): string {
  if (end) return `${nextDay(day)} 00:00:00`;
  const time = FIELD_DAY.exec(text.trim())?.[2];
  return `${day} ${time ? (time.length === 5 ? `${time}:00` : time) : "00:00:00"}`;
}

/** The last day a To covers: the day before when it ends at midnight. */
export function endDayOf(text: string): string | null {
  const match = FIELD_DAY.exec(text.trim());
  if (!match?.[1]) return null;
  const time = match[2] ?? "00:00";
  return /^00:00(:00)?$/.test(time) ? nextDay(match[1], -1) : match[1];
}

function nextDay(day: string, step = 1): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + step * DAY_MS).toISOString().slice(0, 10);
}

function parts(month: string): [number, number] {
  return [Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1];
}
