import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addMonths,
  dayInput,
  endDayOf,
  monthGrid,
  monthLabel,
  withDay,
} from "../src/components/calendar-model";

/** RTL-25: the time picker's calendar, in UTC, weeks starting on Monday. */

test("a month's grid is whole weeks from Monday, with the days around it marked", () => {
  const weeks = monthGrid("2026-12");
  assert.equal(weeks.length, 5);
  assert.deepEqual(
    weeks[0]?.map((day) => `${day.day.slice(8)}${day.inMonth ? "" : "*"}`),
    ["30*", "01", "02", "03", "04", "05", "06"],
  );
  assert.deepEqual(weeks.at(-1)?.at(-1), { day: "2027-01-03", inMonth: false });
});

test("months step across years, and read in words", () => {
  assert.equal(addMonths("2026-12", 1), "2027-01");
  assert.equal(addMonths("2026-01", -1), "2025-12");
  assert.equal(monthLabel("2026-12"), "December 2026");
});

test("a field's day comes from its text; a picked day keeps the field's time", () => {
  assert.equal(dayInput("2026-12-09 06:00:00"), "2026-12-09");
  assert.equal(dayInput("now-6h"), null);
  assert.equal(withDay("2026-12-09 06:15:00", "2026-12-12"), "2026-12-12 06:15:00");
  assert.equal(
    withDay("now-6h", "2026-12-12"),
    "2026-12-12 00:00:00",
    "a relative field starts the day",
  );
});

test("a day picked for To ends that day: the next day at midnight, as the end is not included", () => {
  assert.equal(withDay("2026-12-11 06:00:00", "2026-12-10", { end: true }), "2026-12-11 00:00:00");
  assert.equal(withDay("now", "2026-12-31", { end: true }), "2027-01-01 00:00:00");
  assert.equal(endDayOf("2026-12-11 00:00:00"), "2026-12-10", "the calendar marks the day it ends");
  assert.equal(endDayOf("2026-12-11 06:00:00"), "2026-12-11");
});
