import assert from "node:assert/strict";
import { test } from "node:test";
import { dashboardTimeWindow, savedRangeOf } from "@/lib/views/dashboards/time-window";

/** RTL-35: the dashboard reads the Traces picker's ranges, and saves only a day preset. */

const NOW = new Date("2026-12-10T15:30:00.000Z");

test("no range in the address reads the saved range", () => {
  const window = dashboardTimeWindow({}, "30d", NOW);
  assert.equal(window.picker.preset, "30d");
  assert.deepEqual(window.range, { preset: "30d", from: "2026-11-11", to: "2026-12-10" });
  assert.equal(window.resolved.since.toISOString(), "2026-11-11T00:00:00.000Z");
});

test("no range anywhere reads the default 7 days", () => {
  const window = dashboardTimeWindow({}, null, NOW);
  assert.equal(window.picker.preset, "7d");
  assert.equal(window.range.preset, "7d");
});

test("a range in the address wins over the saved range", () => {
  const window = dashboardTimeWindow({ range: "14d" }, "30d", NOW);
  assert.equal(window.picker.preset, "14d");
  assert.equal(window.range.preset, "14d");
});

test("a relative range reads its instants, and links carry them", () => {
  const window = dashboardTimeWindow({ from: "now-6h", to: "now" }, "30d", NOW);
  assert.equal(window.picker.preset, "relative");
  assert.equal(window.picker.fromText, "now-6h");
  assert.equal(window.resolved.since.toISOString(), "2026-12-10T09:30:00.000Z");
  assert.equal(window.resolved.until.toISOString(), NOW.toISOString());
  assert.deepEqual(window.range, {
    preset: "exact",
    from: "2026-12-10T09:30:00.000Z",
    to: NOW.toISOString(),
  });
});

test("an exact range reads its instants, and links carry them", () => {
  const from = "2026-12-09T06:00:00.000Z";
  const to = "2026-12-09T18:00:00.000Z";
  const window = dashboardTimeWindow({ range: "exact", from, to }, null, NOW);
  assert.equal(window.picker.preset, "exact");
  assert.equal(window.resolved.since.toISOString(), from);
  assert.equal(window.resolved.until.toISOString(), to);
  assert.deepEqual(window.range, { preset: "exact", from, to });
});

test("whole days stay days", () => {
  const window = dashboardTimeWindow(
    { range: "custom", from: "2026-12-01", to: "2026-12-03" },
    "30d",
    NOW,
  );
  assert.equal(window.picker.preset, "custom");
  assert.deepEqual(window.range, { preset: "custom", from: "2026-12-01", to: "2026-12-03" });
});

test("the rolling 24 hours reads as its instants", () => {
  const window = dashboardTimeWindow({ range: "24h" }, null, NOW);
  assert.equal(window.picker.preset, "relative");
  assert.equal(window.range.preset, "exact");
  assert.equal(window.resolved.since.toISOString(), "2026-12-09T15:30:00.000Z");
});

test("a day preset is saved; the default with nothing saved stays nothing", () => {
  assert.equal(savedRangeOf("30d", null), "30d");
  assert.equal(savedRangeOf("14d", "30d"), "14d");
  assert.equal(savedRangeOf("7d", null), null);
  assert.equal(savedRangeOf("7d", "30d"), "7d");
});

test("a range that is not a day preset keeps the saved range", () => {
  for (const kind of ["custom", "exact", "relative"] as const) {
    assert.equal(savedRangeOf(kind, "30d"), "30d");
    assert.equal(savedRangeOf(kind, null), null);
  }
});
