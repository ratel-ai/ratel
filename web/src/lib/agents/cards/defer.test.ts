import assert from "node:assert/strict";
import { test } from "node:test";
import { deferUntil } from "./defer";

// A Wednesday, 22:30 in Rome (UTC+1 in winter).
const NOW = new Date("2026-12-02T21:30:00Z");

test("1h is one hour from now", () => {
  assert.deepEqual(deferUntil({ preset: "1h", now: NOW }), {
    ok: true,
    until: new Date("2026-12-02T22:30:00Z"),
  });
});

test("tomorrow 09:00 is in the member's time zone", () => {
  assert.deepEqual(deferUntil({ preset: "tomorrow_9", now: NOW, timeZone: "Europe/Rome" }), {
    ok: true,
    until: new Date("2026-12-03T08:00:00Z"),
  });
  // Already Thursday in Tokyo (06:30), so tomorrow is Friday.
  assert.deepEqual(deferUntil({ preset: "tomorrow_9", now: NOW, timeZone: "Asia/Tokyo" }), {
    ok: true,
    until: new Date("2026-12-04T00:00:00Z"),
  });
  assert.deepEqual(deferUntil({ preset: "tomorrow_9", now: NOW }), {
    ok: true,
    until: new Date("2026-12-03T09:00:00Z"),
  });
});

test("next Monday 09:00; on a Monday it is the Monday after", () => {
  assert.deepEqual(
    deferUntil({ preset: "next_monday_9", now: NOW, timeZone: "America/New_York" }),
    {
      ok: true,
      until: new Date("2026-12-07T14:00:00Z"),
    },
  );
  const monday = new Date("2026-12-07T10:00:00Z");
  assert.deepEqual(deferUntil({ preset: "next_monday_9", now: monday }), {
    ok: true,
    until: new Date("2026-12-14T09:00:00Z"),
  });
});

test("09:00 across a change to summer time keeps the wall clock", () => {
  // Saturday 2027-03-27; Rome moves to UTC+2 on Sunday 03-28.
  const saturday = new Date("2027-03-27T12:00:00Z");
  assert.deepEqual(
    deferUntil({ preset: "next_monday_9", now: saturday, timeZone: "Europe/Rome" }),
    {
      ok: true,
      until: new Date("2027-03-29T07:00:00Z"),
    },
  );
});

test("custom needs a future date and time; a bad time zone is refused", () => {
  assert.deepEqual(deferUntil({ preset: "custom", now: NOW, until: "2026-12-10T10:00:00Z" }), {
    ok: true,
    until: new Date("2026-12-10T10:00:00Z"),
  });
  assert.equal(deferUntil({ preset: "custom", now: NOW, until: "2026-01-01T00:00:00Z" }).ok, false);
  assert.equal(deferUntil({ preset: "custom", now: NOW }).ok, false);
  assert.equal(deferUntil({ preset: "1h", now: NOW, timeZone: "Mars/Olympus" }).ok, false);
});
