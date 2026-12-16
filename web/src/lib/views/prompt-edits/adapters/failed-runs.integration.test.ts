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
  assert.deepEqual(
    runs.map((run) => [run.traceId, run.agentKey, run.prompt, run.error]),
    [
      ["t-attrs", null, { name: "support-agent", version: 3, source: "platform" }, "agent.run"],
      ["t-fail", "support-agent", null, "Refund 12 was issued twice"],
    ],
  );
});
