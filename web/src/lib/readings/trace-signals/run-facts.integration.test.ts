import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { createFreshPGlite } from "@/lib/platform/db/test-support";
import { PROJECT_ID, setupDb } from "@/lib/readings/trace-signals/signals/integration-support";
import { loadOtelFacts } from "@/lib/readings/trace-signals/signals/otel-facts-query";

/**
 * The run facts Run steps read, against a real schema (ADR-0020): an agent host's spans as Beluga
 * MCP sends them (an `invoke_agent` root, its tool calls, no model spans), the root facts the
 * run-level issues read, and an emitter's own argument hash.
 */

const WINDOW = { start: new Date("2026-11-01T00:00:00Z"), end: new Date("2026-11-20T00:00:00Z") };
let spanCounter = 0;

async function insertSpan(
  client: PGlite,
  span: {
    traceId: string;
    parent: string | null;
    operation: string;
    name?: string;
    status?: number;
    attributes?: Record<string, unknown>;
    at?: string;
    spanClass?: string;
  },
): Promise<string> {
  spanCounter += 1;
  const spanId = spanCounter.toString(16).padStart(16, "0");
  const id = `00000000-0000-4000-8000-${spanCounter.toString().padStart(12, "0")}`;
  const at = span.at ?? "2026-11-10T12:00:00Z";
  await client.query(
    `insert into otel_spans (id, project_id, trace_id, span_id, parent_span_id, name, kind, span_class, started_at, ended_at, duration_ms, status_code, operation_name, attributes)
     values ($1, $2, $3, $4, $5, $6, 1, $7, $8, $8, 10, $9, $10, $11::jsonb)`,
    [
      id,
      PROJECT_ID,
      span.traceId,
      spanId,
      span.parent,
      span.name ?? span.operation,
      span.spanClass ?? (span.operation === "execute_tool" ? "tool" : "other"),
      at,
      span.status ?? 0,
      span.operation,
      JSON.stringify(span.attributes ?? {}),
    ],
  );
  return spanId;
}

async function agentRun(
  client: PGlite,
  traceId: string,
  root: { status?: number; attributes?: Record<string, unknown> },
  tools: readonly Record<string, unknown>[],
) {
  const rootId = await insertSpan(client, {
    traceId,
    parent: null,
    operation: "invoke_agent",
    name: "invoke_agent claude",
    ...root,
  });
  for (const attributes of tools)
    await insertSpan(client, { traceId, parent: rootId, operation: "execute_tool", attributes });
}

test("an agent host's roots read as run facts, only when asked for", async () => {
  const { client, db } = await setupDb();
  const named = { "gen_ai.agent.name": "codex" };
  await agentRun(
    client,
    "a".repeat(32),
    { attributes: { "service.version": "3.8.0", "ratel.run.outcome": "ok" } },
    [named, named],
  );
  await agentRun(
    client,
    "b".repeat(32),
    { attributes: { "service.version": "3.8.0", "ratel.run.outcome": "failed" } },
    [named],
  );
  await agentRun(
    client,
    "c".repeat(32),
    { status: 2, attributes: { "service.version": "3.7.0" } },
    [{}],
  );

  const off = await loadOtelFacts(PROJECT_ID, WINDOW, db);
  assert.equal(off?.roots, undefined, "not asked for: the root spans are not read");
  assert.equal(off?.toolNaming, undefined);
  const facts = await loadOtelFacts(PROJECT_ID, WINDOW, db, undefined, { runFacts: true });
  assert.deepEqual(facts?.roots?.get("a".repeat(32)), {
    failed: false,
    version: "3.8.0",
    runAttrs: true,
    agentRun: true,
  });
  assert.equal(facts?.roots?.get("b".repeat(32))?.failed, true, "a failed ratel.run.outcome");
  assert.equal(facts?.roots?.get("c".repeat(32))?.failed, true, "an error status");
  assert.equal(facts?.roots?.get("c".repeat(32))?.runAttrs, false);
  assert.deepEqual(facts?.toolNaming?.get("c".repeat(32)), { tools: 1, unnamed: 1 });
  assert.deepEqual(facts?.toolNaming?.get("a".repeat(32)), { tools: 2, unnamed: 0 });
});

test("the tool naming counts are index-only scans of the tool spans alone", async () => {
  const { client, db } = await setupDb(createFreshPGlite);
  await agentRun(client, "d".repeat(32), {}, [{ "gen_ai.agent.name": "planner" }, {}]);
  const statements: { sql: string; params: unknown[] }[] = [];
  const query = client.query.bind(client);
  client.query = ((sql: string, params?: unknown[], options?: unknown) => {
    if (/'execute_tool'/.test(sql)) statements.push({ sql, params: params ?? [] });
    return query(sql, params as never[], options as never);
  }) as typeof client.query;

  const facts = await loadOtelFacts(PROJECT_ID, WINDOW, db, undefined, { runFacts: true });
  client.query = query;
  assert.deepEqual(facts?.toolNaming?.get("d".repeat(32)), { tools: 2, unnamed: 1 });

  // The plan of a large table: many spans of other operations and of other days (production timed
  // out reading those), then statistics. A handful of rows says nothing of the plan there.
  await client.query(
    `insert into otel_spans (id, project_id, trace_id, span_id, name, kind, span_class, started_at, ended_at, duration_ms, status_code, operation_name, attributes)
     select gen_random_uuid(), $1, lpad(to_hex(n / 4), 32, '0'), lpad(to_hex(n), 16, '0'), 'chat', 1, 'llm',
       ts, ts, 10, 0, case when n % 3 = 0 then 'execute_tool' else 'chat' end, '{}'::jsonb
     from generate_series(1, 20000) n, lateral (select timestamptz '2026-06-01' + n * interval '10 minutes' as ts) t
     where ts < $2 or ts > $3`,
    [PROJECT_ID, "2026-10-31T00:00:00Z", "2026-11-21T00:00:00Z"],
  );
  await client.exec("analyze otel_spans");
  const plans: string[] = [];
  for (const statement of statements) {
    const { rows } = await client.query<{ "QUERY PLAN": string }>(
      `explain ${statement.sql}`,
      statement.params as never[],
    );
    plans.push(rows.map((row) => row["QUERY PLAN"]).join("\n"));
  }
  assert.equal(plans.length, 2, "one count of the tool spans, one of the unnamed ones");
  assert.match(plans[0] ?? "", /Index Only Scan using otel_spans_project_tools_started_idx/);
  assert.match(
    plans[1] ?? "",
    /Index Only Scan using otel_spans_project_unnamed_tools_started_idx/,
  );
});

test("a failed root read drops the root facts only, never the rest of the OTel facts", async () => {
  const { client, db } = await setupDb(createFreshPGlite);
  await client.query(
    `insert into trace_events (id, project_id, type, session_id, occurred_at, received_at, client_event_id, trace_id, ingest_source, error_message, payload)
     values ('99999999-9999-4999-8999-999999999999', $1, 'invoke_error', 's-1', '2026-11-10T12:00:00Z', '2026-11-10T12:00:00Z', 'e-1', $2, 'otlp', 'timeout', '{}'::jsonb)`,
    [PROJECT_ID, "f".repeat(32)],
  );
  await client.exec("drop table otel_spans cascade");
  const facts = await loadOtelFacts(PROJECT_ID, WINDOW, db, undefined, { runFacts: true });
  assert.ok(facts, "the facts still load");
  assert.equal(facts.stepFacts.get("99999999-9999-4999-8999-999999999999")?.errorType, "timeout");
  assert.equal(facts.roots?.size, 0);
  assert.equal(facts.toolNaming?.size, 0);
});

test("an emitter's own argument hash is read only when asked for (flows on)", async () => {
  const { client, db } = await setupDb();
  await client.query(
    `insert into trace_events (id, project_id, type, session_id, occurred_at, received_at, client_event_id, trace_id, ingest_source, payload)
     values ('88888888-8888-4888-8888-888888888888', $1, 'invoke_end', 's-1', '2026-11-10T12:00:00Z', '2026-11-10T12:00:00Z', 'e-1', $2, 'otlp', '{"sent_arg_hash":"h-1"}'::jsonb)`,
    [PROJECT_ID, "9".repeat(32)],
  );
  const id = "88888888-8888-4888-8888-888888888888";
  const off = await loadOtelFacts(PROJECT_ID, WINDOW, db);
  assert.equal(off?.stepFacts.get(id)?.argHash ?? null, null, "off: as before RTL-410");
  const on = await loadOtelFacts(PROJECT_ID, WINDOW, db, undefined, { emitterArgHash: true });
  assert.equal(on?.stepFacts.get(id)?.argHash, "h-1");
});
