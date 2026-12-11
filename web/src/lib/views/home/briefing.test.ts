import assert from "node:assert/strict";
import { test } from "node:test";
import type { TraceAggregateSummary } from "@/lib/synthesis/traces/queries";
import { overviewBriefing } from "@/lib/views/home/briefing";

function summary(overrides: Partial<TraceAggregateSummary> = {}): TraceAggregateSummary {
  return {
    count: 1471,
    errorCount: 0,
    errorRate: 0,
    p50DurationMs: 6520,
    p95DurationMs: null,
    p99DurationMs: null,
    costUsd: 25.78,
    totalTokens: 0,
    volume: [],
    ...overrides,
  };
}

test("the briefing says how many runs there were, how that changed, what failed and the cost", () => {
  const briefing = overviewBriefing({
    window: 30,
    traces: summary({ count: 1471, errorCount: 37 }),
    previous: summary({ count: 1313 }),
  });
  assert.equal(
    briefing,
    "1,471 runs in the last 30 days, 12% more than the 30 days before. 37 failed (2.5%). They cost $25.78.",
  );
});

test("a small failure share reads as on the Agents page, never as 0.0%", () => {
  assert.equal(
    overviewBriefing({
      window: 7,
      traces: summary({ count: 28_000, errorCount: 1, costUsd: 0 }),
      previous: null,
    }),
    "28,000 runs in the last 7 days. 1 failed (<0.1%).",
  );
});

test("fewer runs, none failed, and no window before to compare with", () => {
  assert.equal(
    overviewBriefing({
      window: 7,
      traces: summary({ count: 80, costUsd: 0 }),
      previous: summary({ count: 100 }),
    }),
    "80 runs in the last 7 days, 20% fewer than the 7 days before. None failed.",
  );
  assert.equal(
    overviewBriefing({
      window: 7,
      traces: summary({ count: 1, costUsd: 0 }),
      previous: null,
    }),
    "1 run in the last 7 days. None failed.",
  );
  assert.equal(
    overviewBriefing({
      window: 7,
      traces: summary({ count: 100, costUsd: 0 }),
      previous: summary({ count: 100 }),
    }),
    "100 runs in the last 7 days, as many as the 7 days before. None failed.",
  );
});

test("too few runs before to compare with: no change is said", () => {
  assert.equal(
    overviewBriefing({
      window: 30,
      traces: summary({ count: 1471, costUsd: 0 }),
      previous: summary({ count: 2 }),
    }),
    "1,471 runs in the last 30 days. None failed.",
  );
});

test("no runs in the window: no briefing", () => {
  assert.equal(
    overviewBriefing({
      window: 30,
      traces: summary({ count: 0 }),
      previous: null,
    }),
    null,
  );
  assert.equal(overviewBriefing({ window: 30, traces: null, previous: null }), null);
});
