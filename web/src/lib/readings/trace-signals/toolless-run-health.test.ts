import assert from "node:assert/strict";
import { test } from "node:test";
import { type DayBucket, emptyBucket } from "@/lib/readings/trace-signals/signals/project-metrics";
import { callsNoTool, dailyFor } from "@/lib/readings/trace-signals/toolless-run-health";

const toolless = { runs: 5, completed: 4, stopped: 0, aborted: 0 };
const day = (over: Partial<DayBucket> = {}): DayBucket => ({
  ...emptyBucket("2026-09-01"),
  turns: 5,
  mix: { declared: 0, inferred: 0, otlp: 5 },
  toolless,
  ...over,
});

test("a reading's days keep the runs that call no tool", () => {
  assert.deepEqual(dailyFor([day()]), [day()]);
});

test("with SDK events beside OpenTelemetry, a run span is no second run", () => {
  const days = [day(), day({ mix: { declared: 3, inferred: 0, otlp: 0 }, toolless: undefined })];
  assert.ok(dailyFor(days).every((each) => each.toolless === undefined));
});

test("one tool call or one search, and the reading has tool figures", () => {
  assert.equal(callsNoTool([day()]), true);
  assert.equal(callsNoTool([day(), day({ searches: 1 })]), false);
  assert.equal(callsNoTool([day(), day({ shaped: 1 })]), false);
  assert.equal(callsNoTool([]), false);
});
