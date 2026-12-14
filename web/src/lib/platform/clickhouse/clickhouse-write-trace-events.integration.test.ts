import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { emptyRange, removeRange } from "@/ingest-replay";
import {
  KNOWN_TRACE_EVENT_TYPES,
  type ParsedTraceEvent,
  parseTraceEvents,
} from "@/lib/ingest/trace-events/parse";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "./test-support";
import { selectRows } from "./write";

/**
 * RTL-2264: every trace event and every search hit, written by consolidation to Postgres (PGlite)
 * and at once to ClickHouse: each kind of event through the path of `POST /api/v1/events` (the
 * runtime source) and through the OTLP bridge, then a consolidation that deletes events (the SDK's
 * own event supersedes the OTLP row) and one that replaces them in place (a runtime event over a
 * legacy row of the same id). The tool calls stay as they were. Against `TEST_CLICKHOUSE_URL`;
 * without it, nothing runs here.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";
const TS = Date.UTC(2026, 11, 2, 9);
type Db = ReturnType<typeof getDb>;

let ch: TestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (CLICKHOUSE_SKIP) return;
  ch = await createTestClickHouse();
  restore = await setClickHouseForWrites(ch.settings);
});

after(async () => {
  if (CLICKHOUSE_SKIP) return;
  await restore();
  await ch.drop();
});

const skip = CLICKHOUSE_SKIP;

/** The fields of each known event type, beside the envelope. */
const FIELDS: Record<(typeof KNOWN_TRACE_EVENT_TYPES)[number], Record<string, unknown>> = {
  search: {
    query: "find docs",
    origin: "agent",
    top_k: 3,
    took_ms: 4,
    hits: [
      { tool_id: "docs", score: 0.9 },
      { tool_id: "web", score: 0.4 },
    ],
  },
  skill_search: { query: "write sql", hits: [{ skill_id: "sql", score: 0.7 }] },
  gateway_search: { query: "q", hits: 5 },
  turn_start: { turn_id: "turn-1", user_message: "hi" },
  skill_invoke: { skill_id: "sql", took_ms: 2 },
  skill_churn: { skill_id: "sql" },
  index_churn: { tool_id: "docs" },
  invoke_start: { tool_id: "docs" },
  invoke_end: { tool_id: "docs", took_ms: 12 },
  invoke_error: { tool_id: "web", took_ms: 30, error: "timeout" },
  gateway_invoke: { tool_id: "docs", took_ms: 3 },
  gateway_error: { tool_id: "docs", error: "denied" },
  upstream_register: { server: "github" },
  upstream_invoke: { server: "github", tool_id: "issues", took_ms: 8 },
  upstream_error: { server: "github", tool_id: "issues", error: "500" },
  auth_refresh: { upstream: "github" },
  auth_needs: { upstream: "github" },
  auth_flow_start: { upstream: "github" },
  auth_flow_end: { upstream: "github" },
  events_dropped: { dropped_count: 3, reason: "overflow" },
  usage_boost: { intent: null, similarity: 0.5, support: 2, promoted: 1 },
  usage_model_mismatch: { built: "a", active: "b", dim_mismatch: true },
  usage_cluster_policy_changed: {
    built_similarity: 0.1,
    built_coverage: 0.2,
    active_similarity: 0.3,
    active_coverage: 0.4,
  },
  usage_ranking_status: { status: "active", reason: "enabled", rev: 1 },
};

/** One event of each known type, one of a type Cloud does not know, and an experiment event. */
function everyKind(prefix: string, ts = TS): Record<string, unknown>[] {
  const known = KNOWN_TRACE_EVENT_TYPES.map((type, n) => ({
    v: 2,
    ts: ts + n,
    session_id: "s",
    source_id: "w",
    trace_id: "t1",
    event_id: `${prefix}-${type}`,
    type,
    ...FIELDS[type],
  }));
  return [
    ...known,
    {
      v: 2,
      ts,
      session_id: "s",
      source_id: "w",
      trace_id: "t1",
      event_id: `${prefix}-new`,
      type: "brand_new",
    },
    {
      v: 2,
      ts,
      session_id: "s",
      source_id: "w",
      trace_id: "t1",
      event_id: `${prefix}-exp`,
      type: "experiment_invocation",
      experiment_id: "x",
      arm: "a",
    },
  ];
}

test("each kind of event, from the SDK and from the OTLP bridge, is in both stores with its hits", {
  skip,
}, async () => {
  const db = await setup();
  await ingest(db, "runtime", everyKind("sdk"));
  await ingest(db, "otlp", everyKind("otel"));
  const events = await assertSame(db);
  // Every type, from each source.
  assert.equal(events, 2 * (KNOWN_TRACE_EVENT_TYPES.length + 2));
  // A search's hits, a skill search's hit, from each source.
  assert.equal(await chCount("trace_event_hits"), 2 * 3);
  // Postgres's tool calls, as before.
  assert.equal(await chCount("tool_calls"), 4);
  await assertToolCallsSame(db);

  // A retried batch lands on the same rows.
  await ingest(db, "runtime", everyKind("sdk"));
  assert.equal(await assertSame(db), events);
});

test("a consolidation that deletes events (superseded OTLP rows) deletes them in ClickHouse, with their hits", {
  skip,
}, async () => {
  const db = await setup();
  // The OTLP bridge's rows first, then the SDK's own events of the same event ids.
  await ingest(db, "otlp", everyKind("e"));
  assert.equal(await chCount("trace_event_hits"), 3);
  await ingest(db, "runtime", everyKind("e", TS + 60_000));
  const events = await assertSame(db);
  assert.equal(events, KNOWN_TRACE_EVENT_TYPES.length + 2);
  const sources = await chRows(
    "SELECT DISTINCT ingest_source AS s FROM trace_events FINAL WHERE project_id = {p:String}",
  );
  assert.deepEqual(sources, [{ s: "runtime" }]);
  assert.equal(await chCount("trace_event_hits"), 3);
  await assertToolCallsSame(db);
});

test("a consolidation that replaces an event in place moves its time, and its hits follow", {
  skip,
}, async () => {
  const db = await setup();
  // A legacy row (no ingest source), then the SDK's event of the same id with a later time.
  await ingest(db, null, everyKind("e"));
  await ingest(db, "runtime", everyKind("e", TS + 86_400_000));
  await assertSame(db);
  const days = await chRows(
    `SELECT DISTINCT toString(toDate(event_time)) AS d FROM trace_event_hits FINAL
      WHERE project_id = {p:String}`,
  );
  assert.deepEqual(days, [{ d: "2026-12-03" }]);
  await assertToolCallsSame(db);
});

test("a replay that removes events removes them in ClickHouse, with their hits and tool calls", {
  skip,
}, async () => {
  const db = await setup();
  await ingest(db, "runtime", everyKind("sdk"));
  await ingest(db, "otlp", everyKind("otel"));
  const range = emptyRange();
  // The OTLP rows of trace t1, and two of the SDK's events.
  range.traceIds.set(P, new Set(["t1"]));
  const ids = await selectRows<{ id: string }>(
    db,
    sql`select id::text as id from trace_events where ingest_source = 'runtime'
      and type in ('search', 'invoke_end')`,
  );
  range.eventIds.set(P, new Set(ids.map((row) => row.id)));
  await removeRange(db as never, range);
  assert.equal(await assertSame(db), KNOWN_TRACE_EVENT_TYPES.length + 2 - 2);
  assert.equal(await chCount("trace_event_hits"), 1);
  await assertToolCallsSame(db);
});

test("with no ClickHouse URL, consolidation writes nothing to ClickHouse", { skip }, async () => {
  const db = await setup();
  const back = await setClickHouseForWrites(ch.settings, null);
  try {
    await ingest(db, "runtime", everyKind("sdk"));
  } finally {
    await back();
  }
  for (const table of ["trace_events", "trace_event_hits", "tool_calls"]) {
    assert.equal(await chCount(table), 0, table);
  }
});

/** The rows of both tables, compared on every column; returns how many events. */
async function assertSame(db: Db): Promise<number> {
  const pgEvents = await selectRows<Record<string, unknown>>(
    db,
    sql`select id::text as id, type, schema_version::text as schema_version, session_id,
        ${pgTime(sql`occurred_at`)} as occurred_at, ${pgTime(sql`received_at`)} as received_at,
        ${pgTime(sql`coalesce(occurred_at, received_at)`)} as event_time, ingest_source,
        client_event_id, event_id, source_id, invocation_id, trace_id, span_id, turn_id, tool_id,
        skill_id, query, origin, took_ms::text as took_ms, error_message, top_k::text as top_k,
        hit_count::text as hit_count, server, end_user_id, environment, payload::text as payload
      from trace_events where project_id = ${P}::uuid order by id`,
  );
  const chEvents = await chRows(
    `SELECT id, type, toString(schema_version) AS schema_version, session_id,
        toString(occurred_at) AS occurred_at, toString(received_at) AS received_at,
        toString(event_time) AS event_time, ingest_source, client_event_id, event_id, source_id,
        invocation_id, trace_id, span_id, turn_id, tool_id, skill_id, query, origin,
        toString(took_ms) AS took_ms, error_message, toString(top_k) AS top_k,
        toString(hit_count) AS hit_count, server, end_user_id, environment, payload
      FROM trace_events FINAL WHERE project_id = {p:String} ORDER BY id`,
  );
  assert.deepEqual(chEvents, pgEvents, "trace_events: ClickHouse holds the rows of Postgres");

  const pgHits = await selectRows<Record<string, unknown>>(
    db,
    sql`select h.trace_event_id::text as trace_event_id, h.rank::text as rank, h.id::text as id,
        h.target_type, h.target_id, h.score::text as score, h.end_user_id,
        ${pgTime(sql`coalesce(e.occurred_at, e.received_at)`)} as event_time
      from trace_event_hits h join trace_events e on e.id = h.trace_event_id
      where h.project_id = ${P}::uuid order by h.trace_event_id, h.rank`,
  );
  const chHits = await chRows(
    `SELECT trace_event_id, toString(rank) AS rank, id, target_type, target_id,
        toString(score) AS score, end_user_id, toString(event_time) AS event_time
      FROM trace_event_hits FINAL WHERE project_id = {p:String} ORDER BY trace_event_id, rank`,
  );
  assert.deepEqual(chHits, pgHits, "trace_event_hits: ClickHouse holds the rows of Postgres");
  return pgEvents.length;
}

/** `tool_calls` as the RQL view gives it from Postgres. */
async function assertToolCallsSame(db: Db): Promise<void> {
  const pg = await selectRows<Record<string, unknown>>(
    db,
    sql`select id::text as id, tool_id as tool,
        case type when 'invoke_error' then 'error' else 'ok' end as status,
        case when ingest_source = 'runtime' then 'sdk' else 'otlp' end as source,
        ${pgTime(sql`coalesce(occurred_at, received_at)`)} as occurred_at
      from trace_events where project_id = ${P}::uuid and type in ('invoke_end', 'invoke_error')
        and tool_id is not null order by id`,
  );
  const inCh = await chRows(
    `SELECT id, tool, status, source, toString(occurred_at) AS occurred_at
      FROM tool_calls FINAL WHERE project_id = {p:String} ORDER BY id`,
  );
  assert.deepEqual(inCh, pg, "tool_calls: ClickHouse holds the tool calls of Postgres");
}

function pgTime(column: ReturnType<typeof sql>) {
  return sql`to_char((${column}) at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US')`;
}

async function chCount(table: string): Promise<number> {
  const [row] = await chRows(
    `SELECT count() AS n FROM ${table} FINAL WHERE project_id = {p:String}`,
  );
  return Number(row?.n);
}

async function chRows(query: string): Promise<Record<string, unknown>[]> {
  const result = await ch.client.query({ query, query_params: { p: P }, format: "JSONEachRow" });
  return result.json();
}

async function setup(): Promise<Db> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${P}', '${ORG}', 'Agent', 'agent');
  `);
  for (const table of ["trace_events", "trace_event_hits", "tool_calls", "logs"]) {
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  }
  return drizzle(client, { schema }) as unknown as Db;
}

/**
 * Stores events as the write paths do: `runtime` as `POST /api/v1/events`, `otlp` as the OTLP
 * bridge (its own idempotency key; the event id links it to the SDK's), null as a legacy row.
 */
async function ingest(
  db: Db,
  source: "runtime" | "otlp" | null,
  events: Record<string, unknown>[],
): Promise<void> {
  const { valid, rejected } = parseTraceEvents(events);
  assert.deepEqual(rejected, []);
  const parsed: ParsedTraceEvent[] = valid.map((event) => ({
    ...event,
    ...(source ? { ingestSource: source } : {}),
    ...(source === "otlp" ? { clientEventId: `otlp:${event.clientEventId}` } : {}),
  }));
  await insertTraceEvents(P, parsed, db as never);
}
