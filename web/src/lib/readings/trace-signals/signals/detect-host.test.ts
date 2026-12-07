import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeTurns } from "@/lib/readings/trace-signals/signals/analyze";
import { gaveUpRuns, HOST_KINDS } from "@/lib/readings/trace-signals/signals/detect-host";
import type { HostRun } from "@/lib/readings/trace-signals/signals/host-accumulators";
import {
  call,
  type OtelTraceSpec,
  otelWorld,
  trace,
} from "@/lib/readings/trace-signals/signals/otel-test-fixtures";
import { contextFor, times } from "@/lib/readings/trace-signals/signals/test-fixtures";
import type { DetectedSignal } from "@/lib/readings/trace-signals/signals/types";
import type { SignalKind } from "@/lib/readings/trace-signals/view";

/**
 * The run-level signals (RTL-410) on worlds shaped like Beluga MCP: an
 * `invoke_agent claude|codex` root per run and the calls it made, no model
 * calls, no words.
 */

function analyze(specs: readonly OtelTraceSpec[], hostSignals = true) {
  const world = otelWorld(specs);
  return analyzeTurns(world.turns, contextFor(world.turns, { otel: world.facts }), {
    hostSignals,
  });
}

const only = (signals: readonly DetectedSignal[], kind: SignalKind) =>
  signals.filter((s) => s.kind === kind);

const ok = (version: string, agent = "invoke_agent claude") =>
  trace([call("task_get", { agent, tookMs: 30 }), call("plan_update", { agent, tookMs: 40 })], {
    root: { version },
  });
const failed = (version: string, agent = "invoke_agent claude") =>
  trace([call("task_get", { agent, tookMs: 30 }), call("plan_update", { agent, tookMs: 40 })], {
    root: { version, failed: true },
  });

test("without OTel facts no run-level kind is measured or found", () => {
  const world = otelWorld([...times(40, () => failed("3.7.0")), ...times(40, () => ok("3.7.1"))]);
  const result = analyzeTurns(world.turns, contextFor(world.turns, { otel: null }), {
    hostSignals: true,
  });
  for (const kind of HOST_KINDS) {
    assert.equal(result.measured.has(kind), false, kind);
    assert.equal(only(result.signals, kind).length, 0, kind);
  }
});

test("release_failing names the release whose runs fail far more than the best one's", () => {
  const result = analyze([
    ...times(1, () => failed("3.7.1")),
    ...times(89, () => ok("3.7.1")),
    ...times(12, () => failed("3.7.0")),
    ...times(84, () => ok("3.7.0")),
    ...times(2, () => failed("3.8.0")),
    ...times(48, () => ok("3.8.0")),
  ]);
  const signals = only(result.signals, "release_failing");
  assert.deepEqual(
    signals.map((s) => s.subjectKey),
    ["version:3.7.0"],
  );
  const [signal] = signals;
  assert.equal(signal!.metrics.k, 12);
  assert.equal(signal!.metrics.n, 96);
  assert.equal(signal!.metrics.bestVersion, "3.7.1");
  assert.equal(signal!.evidence.turnIds.length, 12);
});

test("release_failing needs two releases with enough runs", () => {
  const result = analyze([...times(30, () => failed("3.7.0")), ...times(5, () => ok("3.7.1"))]);
  assert.equal(only(result.signals, "release_failing").length, 0);
});

test("caller_misuse: one tool failing far more for one caller than for the others", () => {
  const gate = (agent: string, error?: string) =>
    trace([call("plan_gate", { agent, ...(error ? { error } : {}) })], { root: {} });
  const result = analyze([
    ...times(15, () => gate("invoke_agent codex", "validation")),
    ...times(85, () => gate("invoke_agent codex")),
    ...times(1, () => gate("invoke_agent claude", "validation")),
    ...times(99, () => gate("invoke_agent claude")),
  ]);
  const signals = only(result.signals, "caller_misuse");
  assert.deepEqual(
    signals.map((s) => s.subjectKey),
    ["caller:codex|plan_gate"],
  );
  assert.equal(signals[0]!.metrics.errorType, "validation");
  assert.equal(signals[0]!.metrics.othersK, 1);
  assert.deepEqual(signals[0]!.subjectIds, ["plan_gate"]);
});

test("caller_misuse stays quiet when both callers fail alike", () => {
  const gate = (agent: string, error?: string) =>
    trace([call("plan_gate", { agent, ...(error ? { error } : {}) })], { root: {} });
  const result = analyze([
    ...times(10, () => gate("codex", "validation")),
    ...times(90, () => gate("codex")),
    ...times(9, () => gate("claude", "validation")),
    ...times(91, () => gate("claude")),
  ]);
  assert.equal(only(result.signals, "caller_misuse").length, 0);
});

test("tool_mostly_failing: a tool failing on a large share of its calls", () => {
  const start = (error?: string) =>
    trace([call("plan_start_task", error ? { error } : {}), call("task_get")], { root: {} });
  const result = analyze([...times(42, () => start("not_ready")), ...times(58, () => start())]);
  const signals = only(result.signals, "tool_mostly_failing");
  assert.deepEqual(
    signals.map((s) => s.subjectKey),
    ["plan_start_task"],
  );
  assert.equal(signals[0]!.metrics.errorType, "not_ready");
  assert.equal(signals[0]!.metrics.share, 0.42);
});

test("gave_up_after_failure: failed runs nobody followed with one that worked", () => {
  const t0 = Date.parse("2026-11-01T00:00:00Z");
  const minute = 60_000;
  const specs: OtelTraceSpec[] = [];
  // 20 conversations that end on a failed run, 4 retried within 15 minutes and fixed.
  for (let i = 0; i < 24; i += 1) {
    const session = `conv-${i}`;
    const start = t0 + i * 60 * minute;
    specs.push(trace([call("task_get")], { session, start, root: {} }));
    specs.push(
      trace([call("task_get")], { session, start: start + 5 * minute, root: { failed: true } }),
    );
    if (i >= 20)
      specs.push(trace([call("task_get")], { session, start: start + 10 * minute, root: {} }));
  }
  // A run far later keeps the window open past the last failure.
  specs.push(
    trace([call("task_get")], { session: "late", start: t0 + 40 * 60 * minute, root: {} }),
  );
  const result = analyze(specs);
  const signals = only(result.signals, "gave_up_after_failure");
  assert.equal(signals.length, 1);
  assert.equal(signals[0]!.metrics.n, 24);
  assert.equal(signals[0]!.metrics.k, 20);
  assert.equal(signals[0]!.metrics.lastInConversation, 20);
  assert.equal(signals[0]!.metrics.recovered, 4);
});

test("gaveUpRuns leaves out failures too close to the window's end and runs without a conversation", () => {
  const run = (
    turnId: string,
    sessionId: string | null,
    at: number,
    isFailed: boolean,
  ): HostRun => ({
    turnId,
    sessionId,
    startedAt: at,
    endedAt: at + 1_000,
    failed: isFailed,
    sample: { turnId, eventId: null, at, source: "otlp" },
  });
  const read = gaveUpRuns(
    [
      run("a", "c1", 0, true),
      run("b", "c1", 60_000, false),
      run("c", "c2", 0, true),
      run("d", null, 0, true),
      run("e", "c3", 990_000, true),
    ],
    1_000_000,
    900_000,
  );
  assert.equal(read.failed, 2, "the trace-only run and the one near the end are left out");
  assert.equal(read.recovered, 1);
  assert.deepEqual(
    read.gaveUp.map((r) => r.turnId),
    ["c"],
  );
});

test("stalled_calls: a quick tool whose calls sometimes hang, long-polls left out", () => {
  const result = analyze([
    ...times(200, () => trace([call("task_get", { tookMs: 26 })], { root: {} })),
    ...times(6, () => trace([call("task_get", { tookMs: 60_000 })], { root: {} })),
    ...times(100, () => trace([call("wait_for_chat", { tookMs: 20 })], { root: {} })),
    ...times(30, () => trace([call("wait_for_chat", { tookMs: 120_000 })], { root: {} })),
  ]);
  const signals = only(result.signals, "stalled_calls");
  assert.deepEqual(
    signals.map((s) => s.subjectKey),
    ["task_get"],
  );
  assert.equal(signals[0]!.metrics.k, 6);
  assert.equal(signals[0]!.metrics.medianMs, 26);
});

test("telemetry_gap: some runs send ratel.run.* and some do not, the older release named", () => {
  const result = analyze([
    ...times(60, () => trace([call("task_get")], { root: { version: "3.8.0", runAttrs: true } })),
    ...times(40, () => trace([call("task_get")], { root: { version: "3.6.1", runAttrs: false } })),
  ]);
  const signals = only(result.signals, "telemetry_gap");
  assert.deepEqual(
    signals.map((s) => s.subjectKey),
    ["gap:run_attrs"],
  );
  assert.equal(signals[0]!.metrics.k, 40);
  assert.deepEqual(signals[0]!.metrics.versions, ["3.6.1"]);
});

test("telemetry_gap stays quiet when nothing sends it: that is a setup step", () => {
  const result = analyze(
    times(100, () => trace([call("task_get")], { root: { runAttrs: false } })),
  );
  assert.equal(only(result.signals, "telemetry_gap").length, 0);
  assert.ok(result.measured.has("telemetry_gap"));
});

test("a run that failed on its own counts for the release even when its calls worked", () => {
  const result = analyze([
    ...times(40, () => ok("2.0.0")),
    ...times(20, () => failed("1.0.0")),
    ...times(20, () => ok("1.0.0")),
  ]);
  assert.deepEqual(
    only(result.signals, "release_failing").map((s) => s.metrics.version),
    ["1.0.0"],
  );
});

test("with projectProfiles off a run-level kind is measured but never raised", () => {
  const specs = [...times(40, () => failed("3.7.0")), ...times(40, () => ok("3.7.1"))];
  assert.equal(only(analyze(specs).signals, "release_failing").length, 1, "on: raised");
  const off = analyze(specs, false);
  assert.deepEqual(
    off.signals.filter((s) => (HOST_KINDS as readonly string[]).includes(s.kind)),
    [],
  );
  assert.ok(off.measured.has("release_failing"), "still measured, so an open one closes");
});
