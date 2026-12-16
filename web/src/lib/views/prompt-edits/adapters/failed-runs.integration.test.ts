import assert from "node:assert/strict";
import { test } from "node:test";
import { CLICKHOUSE_SKIP, testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";
import { clickHouseFailedRuns } from "./failed-runs";

/** The failed-runs adapter against the test process's ClickHouse (RTL-2303). */

const PROJECT = "11111111-1111-4111-8111-111111111111";

function span(over: Record<string, unknown>) {
  return {
    project_id: PROJECT,
    trace_id: "t-ok",
    span_id: "s1",
    parent_span_id: null,
    name: "agent.run",
    started_at: "2026-12-10 10:00:00.000000",
    ended_at: "2026-12-10 10:00:01.000000",
    duration_ms: 1000,
    status_code: 1,
    attributes: {},
    agent_key: "support-agent",
    ...over,
  };
}

test("each trace with a failed span is a failed run, with its agent, prompt and first error", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const ch = testProcessClickHouse();
  assert.ok(ch);
  await ch.client.insert({
    table: "spans",
    format: "JSONEachRow",
    values: [
      span({ trace_id: "t-ok", span_id: "a" }),
      span({ trace_id: "t-fail", span_id: "b" }),
      span({
        trace_id: "t-fail",
        span_id: "c",
        parent_span_id: "b",
        started_at: "2026-12-10 10:00:00.500000",
        status_code: 2,
        name: "tool.refund",
        attributes: { "error.message": "Refund 12 was issued twice" },
      }),
      // Two model calls at the same time, each matched by its text: one span's match, whole.
      span({
        trace_id: "t-fail",
        span_id: "f",
        parent_span_id: "b",
        started_at: "2026-12-10 10:00:00.200000",
        attributes: {
          "ratel.prompt.inferred_name": "support-agent",
          "ratel.prompt.inferred_version": "2",
          "ratel.prompt.match": "text",
        },
      }),
      span({
        trace_id: "t-fail",
        span_id: "g",
        parent_span_id: "b",
        started_at: "2026-12-10 10:00:00.200000",
        attributes: {
          "ratel.prompt.inferred_name": "billing",
          "ratel.prompt.inferred_candidate": "cand-1",
          "ratel.prompt.match": "text",
        },
      }),
      span({
        trace_id: "t-attrs",
        span_id: "d",
        status_code: 2,
        agent_key: null,
        started_at: "2026-12-10 11:00:00.000000",
        attributes: {
          "ratel.prompt.name": "support-agent",
          "ratel.prompt.version": "3",
          "ratel.prompt.source": "platform",
        },
      }),
      span({
        trace_id: "t-old",
        span_id: "e",
        status_code: 2,
        started_at: "2026-11-01 10:00:00.000000",
      }),
    ],
  });
  const runs = await clickHouseFailedRuns(async () => ch.client).failedRuns(
    PROJECT,
    new Date("2026-12-01T00:00:00Z"),
    10,
  );
  const matched = runs.find((run) => run.traceId === "t-fail")?.matched ?? [];
  assert.deepEqual(
    [...matched].sort((a, b) => a.name.localeCompare(b.name)),
    [
      { name: "billing", version: null, candidateId: "cand-1" },
      { name: "support-agent", version: 2, candidateId: null },
    ],
  );
  assert.deepEqual(
    runs.map((run) => [run.traceId, run.agentKey, run.prompts, run.error]),
    [
      ["t-attrs", null, [{ name: "support-agent", version: 3, source: "platform" }], "agent.run"],
      ["t-fail", "support-agent", [], "Refund 12 was issued twice"],
    ],
  );
});

test("a trace that read two prompts keeps each read span's name, version and source together", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const ch = testProcessClickHouse();
  assert.ok(ch);
  // The SDK's `ratel.prompt.read` spans (ratel-sdk #101): one per prompt read, never on the host span.
  await ch.client.insert({
    table: "spans",
    format: "JSONEachRow",
    values: [
      span({ trace_id: "t-two", span_id: "r0", status_code: 2, name: "agent.run" }),
      span({
        trace_id: "t-two",
        span_id: "r1",
        parent_span_id: "r0",
        name: "ratel.prompt.read",
        attributes: {
          "ratel.prompt.name": "support-agent",
          "ratel.prompt.version": "3",
          "ratel.prompt.source": "platform",
        },
      }),
      span({
        trace_id: "t-two",
        span_id: "r2",
        parent_span_id: "r0",
        name: "ratel.prompt.read",
        attributes: { "ratel.prompt.name": "triage", "ratel.prompt.source": "fallback" },
      }),
    ],
  });
  const runs = await clickHouseFailedRuns(async () => ch.client).failedRuns(
    PROJECT,
    new Date("2026-12-01T00:00:00Z"),
    10,
  );
  const two = runs.find((run) => run.traceId === "t-two");
  assert.deepEqual(
    [...(two?.prompts ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
    [
      { name: "support-agent", version: 3, source: "platform" },
      { name: "triage", version: null, source: "fallback" },
    ],
  );
});
