import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import {
  seedSpans,
  seedTraceEvents,
  seedTraceSummaries,
} from "@/lib/platform/clickhouse/seed/test-support";
import { compileRql, describeRqlSchema } from "../compile";
import { createRqlGate, runRql } from "../run";
import {
  clickHouseTime,
  createProcessRqlClickHouse,
  type RqlTestClickHouse,
} from "./clickhouse-support";

/**
 * RP-1811 on ClickHouse: the per-run columns of rql.traces, the trace, cache and stop columns of
 * rql.events, and rql.tool_calls for a project that sends only SDK
 * events.
 *
 * Project OTEL has one trace t1: an llm_call span with its model call in model_calls (cache
 * writes 300, finish_reason length) and a tool span. Project SDK has no span: 3 calls of search
 * (one failed) and 1 of fetch, from the SDK.
 */

const NOW = new Date();
const OTEL = randomUUID();
const SDK = randomUUID();

let ch: RqlTestClickHouse;

before(async () => {
  const at = new Date(NOW.getTime() - 3_600_000);
  await seedTraceSummaries([
    {
      projectId: OTEL,
      traceId: "t1",
      startedAt: at,
      durationMs: 900,
      hasError: false,
      inputTokens: 1200,
      outputTokens: 80,
      costUsd: "0.01",
      models: ["m"],
      tools: ["search", "fetch"],
      spansMaxReceivedAt: new Date(),
      toolCalls: 2,
      llmCalls: 1,
      firstInputTokens: 1200,
      idleMs: 150,
      maxGapMs: 100,
      finishReason: "length",
    },
  ]);
  const span = (spanId: string, spanClass: string) => ({
    id: randomUUID(),
    projectId: OTEL,
    traceId: "t1",
    spanId,
    name: spanId,
    kind: 1,
    spanClass,
    startedAt: at,
    endedAt: at,
    durationMs: 10,
    statusCode: 1,
    attributes: {},
  });
  await seedSpans([span("llm", "llm_call"), span("tool", "tool")]);
  ch = await createProcessRqlClickHouse();
  // The model call that ingest stored for the llm span, and one of another trace.
  await ch.insert(
    "model_calls",
    (
      [
        ["t1", "llm", 300],
        ["t2", "llm", 999],
      ] as const
    ).map(([trace, spanId, writes]) => {
      const id = randomUUID();
      return {
        project_id: OTEL,
        dedupe_hash: id,
        id,
        trace_id: trace,
        span_id: spanId,
        occurred_at: clickHouseTime(at),
        received_at: clickHouseTime(at),
        provider: "p",
        model: "m",
        finish_reason: "length",
        input_tokens: 1200,
        output_tokens: 80,
        cache_write_tokens: writes,
        version: 1,
        _key: id,
      };
    }),
  );
  const event = (type: string, tool: string | null, clientEventId: string = randomUUID()) => ({
    id: randomUUID(),
    projectId: SDK,
    type,
    occurredAt: at,
    ingestSource: "runtime",
    clientEventId,
    toolId: tool,
    payload: {},
  });
  await seedTraceEvents([
    ...(
      [
        ["search", "invoke_end"],
        ["search", "invoke_end"],
        ["search", "invoke_error"],
        ["fetch", "invoke_end"],
      ] as const
    ).map(([tool, type]) => ({ ...event(type, tool), tookMs: 40 })),
    // Not a tool call: a search event, and an invoke with no tool.
    event("search", null, "x1"),
    event("invoke_end", null, "x2"),
  ]);
});
after(() => ch.drop());

test("traces gives the per-run rollup columns", async () => {
  const result = await run(
    OTEL,
    "select tool_calls, llm_calls, first_input_tokens, idle_ms, max_gap_ms, finish_reason from traces",
  );
  assert.deepEqual(result.rows, [[2, 1, 1200, 150, 100, "length"]]);
});

test("events gives the trace's tools and tasks, and the model call's cache writes and stop reason", async () => {
  const result = await run(
    OTEL,
    "select span_id, tools, tasks, cache_write_tokens, finish_reason from events order by span_id",
  );
  assert.deepEqual(result.rows, [
    ["llm", ["search", "fetch"], [], 300, "length"],
    ["tool", ["search", "fetch"], [], null, null],
  ]);
});

test("tool_calls has the calls of a project that sends only SDK events", async () => {
  const result = await run(
    SDK,
    "select tool, count(*) as calls, count_if(status = 'error') as errors, max(source) as source from tool_calls group by tool order by calls desc",
  );
  assert.deepEqual(result.rows, [
    ["search", 3, 1, "sdk"],
    ["fetch", 1, 0, "sdk"],
  ]);
  const none = await run(OTEL, "select count(*) from tool_calls");
  assert.deepEqual(none.rows, [[0]]);
});

test("describe_rql_schema lists the new table and columns", () => {
  const tables = new Map(
    describeRqlSchema().tables.map((table) => [table.name, table.columns.map((c) => c.name)]),
  );
  for (const [table, columns] of [
    ["traces", ["tool_calls", "llm_calls", "first_input_tokens", "idle_ms", "max_gap_ms"]],
    ["events", ["tools", "tasks", "cache_write_tokens", "finish_reason"]],
    ["tool_calls", ["tool", "status", "duration_ms", "occurred_at", "source", "trace_id"]],
  ] as const) {
    for (const column of columns) {
      assert.ok(tables.get(table)?.includes(column), `${table}.${column}`);
    }
  }
});

async function run(project: string, query: string): Promise<{ rows: unknown[][] }> {
  const compiled = await compileRql(query, { now: NOW, content: "allowed" });
  assert.ok(compiled.ok, `${query}: ${JSON.stringify(compiled)}`);
  const result = await runRql(
    compiled,
    { projectId: project },
    { executor: ch.executor, gate: createRqlGate(), observe: async () => {} },
  );
  assert.ok(result.ok, `${query}: ${JSON.stringify(result)}`);
  return result;
}
