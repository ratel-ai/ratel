import assert from "node:assert/strict";
import { test } from "node:test";
import { checkSchedule, nextSlot } from "./schedule";

const NOW = new Date("2026-11-25T10:30:00Z"); // a Wednesday

test("the next slot of every Monday at 09:00 in a time zone", () => {
  assert.equal(
    nextSlot("0 9 * * 1", "Europe/Rome", NOW)?.toISOString(),
    "2026-11-30T08:00:00.000Z",
  );
  assert.equal(nextSlot("0 9 * * 1", "UTC", NOW)?.toISOString(), "2026-11-30T09:00:00.000Z");
});

test("the next slot is strictly after the given time", () => {
  const slot = new Date("2026-11-30T09:00:00Z");
  assert.equal(nextSlot("0 9 * * 1", "UTC", slot)?.toISOString(), "2026-12-07T09:00:00.000Z");
});

test("a valid schedule passes", () => {
  assert.deepEqual(checkSchedule("0 9 * * 1", "Europe/Rome", NOW), { ok: true });
  assert.deepEqual(checkSchedule("*/15 * * * *", "UTC", NOW), { ok: true });
});

test("a bad cron, a bad time zone and a too frequent schedule are refused", () => {
  assert.equal(checkSchedule("every monday", "UTC", NOW).ok, false);
  assert.equal(checkSchedule("0 9 * * 1 *", "UTC", NOW).ok, false);
  assert.equal(checkSchedule("61 9 * * 1", "UTC", NOW).ok, false);
  assert.equal(checkSchedule("0 9 * * 1", "Mars/Olympus", NOW).ok, false);
  const frequent = checkSchedule("*/5 * * * *", "UTC", NOW);
  assert.deepEqual(frequent, { ok: false, error: "A routine runs at most every 15 minutes." });
});
