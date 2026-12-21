import assert from "node:assert/strict";
import { test } from "node:test";
import { incidentChartRange, incidentDurationText } from "./view";

const OPENED = new Date("2026-11-24T10:20:00Z");
const HOUR = 3_600_000;

test("the chart shows the day before the incident, the incident and 6 hours after it, by the hour", () => {
  const resolvedAt = new Date(OPENED.getTime() + 2 * HOUR);
  const now = new Date(OPENED.getTime() + 30 * HOUR);
  assert.deepEqual(incidentChartRange({ openedAt: OPENED, resolvedAt }, "hour", now), {
    since: new Date("2026-11-23T10:00:00Z"),
    until: new Date("2026-11-24T18:20:00Z"),
    bucket: "hour",
  });
  // Open, or resolved a moment ago: up to now.
  const soon = new Date(OPENED.getTime() + 3 * HOUR);
  assert.deepEqual(
    incidentChartRange({ openedAt: OPENED, resolvedAt: null }, "hour", soon).until,
    soon,
  );
  assert.deepEqual(incidentChartRange({ openedAt: OPENED, resolvedAt }, "hour", soon).until, soon);
});

test("a measure without hours, or an incident of more than 5 days, is drawn by the day", () => {
  const now = new Date(OPENED.getTime() + 10 * 24 * HOUR);
  const short = incidentChartRange({ openedAt: OPENED, resolvedAt: null }, "day", now);
  assert.deepEqual([short.since, short.bucket], [new Date("2026-11-17T00:00:00Z"), "day"]);
  const long = incidentChartRange({ openedAt: OPENED, resolvedAt: null }, "hour", now);
  assert.equal(long.bucket, "day");
});

test("an incident's duration reads in minutes, hours and days", () => {
  assert.deepEqual(
    [20_000, 14 * 60_000, 2 * HOUR + 14 * 60_000, 2 * HOUR, 3 * 24 * HOUR + 4 * HOUR + 59_000].map(
      incidentDurationText,
    ),
    ["under a minute", "14 min", "2 h 14 min", "2 h", "3 d 4 h"],
  );
});
