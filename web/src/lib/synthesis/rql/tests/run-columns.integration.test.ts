import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { createPgRqlExecutor, type RqlPool } from "../adapters/pg-executor";
import { compileRql, describeRqlSchema } from "../compile";
import { createRqlGate, runRql } from "../run";
import { pglitePool } from "./test-support";

/**
 * RP-1811 on Postgres (PGlite, every migration): the per-run columns of rql.traces, the trace,
 * cache and stop columns of rql.events, and rql.tool_calls for a project that sends only SDK
 * events.
 *
 * Project OTEL has one trace t1: an llm_call span with its model call in public.events (cache
 * writes 300, finish_reason length) and a tool span. Project SDK has no span: 3 calls of search
 * (one failed) and 1 of fetch, from the SDK.
 */

const NOW = new Date();
const OTEL = randomUUID();
const SDK = randomUUID();

let pool: RqlPool & { end(): Promise<void> };

before(async () => {
  pool = await pglitePool();
  const client = await pool.connect();
  const q = (text: string, values: unknown[]) => client.query({ text, values });
  const at = new Date(NOW.getTime() - 3_600_000).toISOString();
  try {
    for (const project of [OTEL, SDK]) {
      await q("insert into projects (id, organization_id, name, slug) values ($1, $2, $3, $3)", [
        project,
        randomUUID(),
        `p-${project.slice(0, 8)}`,
      ]);
    }
    await q(
      `insert into otel_trace_summaries (project_id, trace_id, started_at, duration_ms, has_error,
         input_tokens, output_tokens, cost_usd, models, tools, spans_max_received_at, tool_calls,
         llm_calls, first_input_tokens, idle_ms, max_gap_ms, finish_reason)
       values ($1, 't1', $2, 900, false, 1200, 80, 0.01, '{m}', '{search,fetch}', now(), 2, 1,
         1200, 150, 100, 'length')`,
      [OTEL, at],
    );
    const span = (spanId: string, spanClass: string) =>
      q(
        `insert into otel_spans (id, project_id, trace_id, span_id, name, kind, span_class,
           started_at, ended_at, duration_ms, status_code, attributes)
         values (gen_random_uuid(), $1, 't1', $2, $2, 1, $3, $4, $4, 10, 1, '{}')`,
        [OTEL, spanId, spanClass, at],
      );
    await span("llm", "llm_call");
    await span("tool", "tool");
    // The model call that ingest stored for the llm span, and one of another trace.
    for (const [trace, spanId, writes] of [
      ["t1", "llm", 300],
      ["t2", "llm", 999],
    ] as const) {
      await q(
        `insert into events (project_id, received_at, occurred_at, provider, model, finish_reason,
           input_tokens, output_tokens, cache_write_tokens, trace_id, span_id)
         values ($1, $2, $2, 'p', 'm', 'length', 1200, 80, $3, $4, $5)`,
        [OTEL, at, writes, trace, spanId],
      );
    }
    for (const [tool, type] of [
      ["search", "invoke_end"],
      ["search", "invoke_end"],
      ["search", "invoke_error"],
      ["fetch", "invoke_end"],
    ]) {
      await q(
        `insert into trace_events (id, project_id, type, occurred_at, ingest_source,
           client_event_id, tool_id, took_ms, payload)
         values (gen_random_uuid(), $1, $2, $3, 'runtime', gen_random_uuid()::text, $4, 40, '{}')`,
        [SDK, type, at, tool],
      );
    }
    // Not a tool call: a search event, and an invoke with no tool.
    await q(
      `insert into trace_events (id, project_id, type, occurred_at, ingest_source, client_event_id,
         tool_id, payload)
       values (gen_random_uuid(), $1, 'search', $2, 'runtime', 'x1', null, '{}'),
              (gen_random_uuid(), $1, 'invoke_end', $2, 'runtime', 'x2', null, '{}')`,
      [SDK, at],
    );
  } finally {
    client.release();
  }
});
after(() => pool.end());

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
  const compiled = await compileRql(query, { now: NOW });
  assert.ok(compiled.ok, `${query}: ${JSON.stringify(compiled)}`);
  const result = await runRql(
    compiled,
    { projectId: project },
    { executor: createPgRqlExecutor(pool), gate: createRqlGate(), observe: async () => {} },
  );
  assert.ok(result.ok, `${query}: ${JSON.stringify(result)}`);
  return result;
}
