import assert from "node:assert/strict";
import { test } from "node:test";
import { sdkRunTraces, withoutSdkRuns } from "@/lib/ledger/turns/run-traces";
import type { NormalizedEvent } from "@/lib/ledger/types";

const run = (traceId: string, over: Partial<NormalizedEvent> = {}): NormalizedEvent => ({
  id: `run-${traceId}`,
  type: "agent_run",
  role: "run",
  lane: "otlp",
  sessionId: "s1",
  sourceId: "shop",
  occurredAt: 1_000,
  receivedAt: 9_000,
  declaredTurnId: null,
  traceId,
  endUserKey: null,
  queryHash: null,
  topK: null,
  hitCount: null,
  hitIds: [],
  hitScores: null,
  targetType: null,
  targetId: "triage",
  invocationId: null,
  tookMs: 500,
  outcome: "ok",
  ...over,
});

test("a run is the SDK's when a call of the SDK carries its trace, whatever its session", () => {
  const calls = [{ sessionId: "other", traceId: "t1", at: 1_200 }];
  assert.deepEqual([...sdkRunTraces([run("t1"), run("t2")], calls)], ["t1"]);
});

test("a call with no trace id belongs to the run of its session that it falls inside", () => {
  const call = (sessionId: string, at: number) => ({ sessionId, traceId: null, at });
  assert.deepEqual([...sdkRunTraces([run("t1")], [call("s1", 1_500)])], ["t1"]);
  assert.deepEqual([...sdkRunTraces([run("t1")], [call("s1", 1_501)])], []);
  assert.deepEqual([...sdkRunTraces([run("t1")], [call("s2", 1_200)])], []);
});

test("a call that carries the trace of another run says nothing about this one", () => {
  const calls = [{ sessionId: "s1", traceId: "t9", at: 1_200 }];
  assert.deepEqual([...sdkRunTraces([run("t1")], calls)], []);
});

test("only the run rows of the SDK's traces are left out", () => {
  const call = run("t1", { id: "call", type: "invoke_end", role: "end" });
  const kept = withoutSdkRuns([run("t1"), call, run("t2")], new Set(["t1"]));
  assert.deepEqual(
    kept.map((event) => event.id),
    ["call", "run-t2"],
  );
});
