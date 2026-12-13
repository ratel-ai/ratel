import assert from "node:assert/strict";
import { test } from "node:test";
import { coverageRuns, readingCoverage } from "@/lib/readings/trace-signals/coverage";

const READ_AT = new Date("2026-12-11T02:00:00Z");
const of = (read: number, turns: number, traces: number, over = {}) =>
  readingCoverage({
    readAt: READ_AT,
    windowDays: 90,
    turnsScanned: read,
    mix: { declared: 0, inferred: 0, otlp: read },
    held: { turns, traces, cap: 100_000 },
    ...over,
  });

test("a reading is low when the window holds twice the runs it read, in the ledger or in the traces", () => {
  assert.equal(of(51, 100, 0).low, false, "more than half");
  assert.equal(of(50, 100, 0).low, true, "half, where the sweep reads again");
  const traced = of(55, 10_000, 30_000);
  assert.deepEqual(
    [traced.low, traced.runsRead, traced.runsInWindow],
    [true, 55, 30_000],
    "runs with no turn in the ledger count",
  );
  assert.equal(coverageRuns(traced), "55 of the 30,000 runs in the last 90 days");
});

test("a count never says fewer runs than were read, and a capped one says so", () => {
  assert.equal(of(120, 100, 0).runsInWindow, 120, "old turns left the window since");
  const capped = of(40_000, 100_000, 0);
  assert.equal(capped.low, true);
  assert.equal(coverageRuns(capped), "40,000 of the 100,000+ runs in the last 90 days");
});

test("SDK runs are counted in the ledger only: one of them can be many traces", () => {
  assert.equal(of(100, 100, 900, { mix: { declared: 90, inferred: 0, otlp: 10 } }).low, false);
});

test("turns a reading leaves out on purpose are read, not missed", () => {
  assert.equal(of(60, 290, 0, { turnsInWindow: 280 }).low, false);
});
