import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { getTableColumns } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { readTraceEvents, type TraceEventColumn } from "@/lib/ingest/trace-events/clickhouse-read";
import { traceEvents } from "@/lib/ingest/trace-events/schema";
import { telemetryReadStore, withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { traceIdsForTurns } from "@/lib/views/lineage/turn-traces";
import { loadStepContent } from "@/lib/views/session-chat/inspect-load";
import { loadTraceSession } from "@/lib/views/session-chat/trace-session";
import { loadTurnTraceIds } from "@/lib/views/session-chat/turn-traces";
import { loadTurnDetail } from "@/lib/views/traces/turn-detail";
import { loadSessionLens } from "./annotations-load";
import { loadSessionReplay } from "./load";

/**
 * The session replay, the session chat, the lineage and the turn page read their trace events
 * from ClickHouse as from Postgres (RTL-2267): each reader gives the same answer on both stores.
 * The events are seeded in Postgres and reach ClickHouse through the backfill. Without
 * `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
const ORG = "22222222-2222-4222-8222-222222222221";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT = "11111111-1111-4111-8111-111111111112";
const TURN_1 = "33333333-3333-4333-8333-333333333331";
const TURN_2 = "33333333-3333-4333-8333-333333333332";
const SEARCH = "44444444-4444-4444-8444-444444444441";
const INVOKE = "44444444-4444-4444-8444-444444444442";
const PRUNED = "44444444-4444-4444-8444-444444444443";
const FOREIGN = "44444444-4444-4444-8444-444444444444";
const CALL_1 = "55555555-5555-4555-8555-555555555551";
const TRACE_RUNTIME = "a".repeat(32);
const TRACE_OTLP = "b".repeat(32);
const NOW = new Date("2026-10-21T00:00:00Z");

type Db = ReturnType<typeof getDb>;
let client: PGlite;
let db: Db;
let chServer: RqlTestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (skip) return;
  client = await createMigratedPGlite();
  await seed();
  db = drizzle(client, { schema }) as unknown as Db;
  chServer = await createRqlTestClickHouse();
  await backfillToClickHouse(chServer, db, [PROJECT, OTHER_PROJECT], NOW.getTime());
  restore = await setClickHouseForWrites(chServer.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await chServer.drop();
  await client.close();
});

test("every column of an event reads the same from both stores", { skip }, async () => {
  const columns = Object.keys(getTableColumns(traceEvents)) as TraceEventColumn[];
  const byId = (rows: { id: string }[]) => rows.sort((a, b) => a.id.localeCompare(b.id));
  const rows = await same("by id", async () =>
    byId(await readTraceEvents(db, PROJECT, { ids: [SEARCH, INVOKE, PRUNED, FOREIGN] }, columns)),
  );
  assert.deepEqual(
    rows.map((row) => row.id),
    [SEARCH, INVOKE],
  );
  const traced = await same("by trace", async () =>
    byId(await readTraceEvents(db, PROJECT, { traceIds: [TRACE_RUNTIME] }, ["id", "type"])),
  );
  assert.equal(traced.length, 2);
  assert.deepEqual(await readTraceEvents(db, PROJECT, { ids: [] }, ["id"]), []);
});

test("the session replay's timeline and lens", { skip }, async () => {
  const replay = await same("loadSessionReplay", () => loadSessionReplay(PROJECT, "s1", db));
  assert.ok(replay);
  assert.ok(replay.timeline.steps.length > 0);
  await same("loadSessionLens", () => loadSessionLens(PROJECT, replay.timeline, db));
});

test("a trace's session, a turn's traces and the lineage's traces", { skip }, async () => {
  const session = await same("loadTraceSession", () =>
    loadTraceSession(PROJECT, TRACE_RUNTIME, { readContent: true }, db),
  );
  assert.equal(session?.sessionId, "s1");
  const traces = await same("loadTurnTraceIds", async () => [
    ...(await loadTurnTraceIds(PROJECT, [TURN_1, TURN_2], db)).entries(),
  ]);
  assert.ok(traces.some(([turn, ids]) => turn === TURN_1 && ids.includes(TRACE_RUNTIME)));
  const lineage = await same("traceIdsForTurns", async () => [
    ...(await traceIdsForTurns(PROJECT, [TURN_1, TURN_2], db)).entries(),
  ]);
  assert.deepEqual(lineage.sort(), [
    [TURN_1, TRACE_RUNTIME],
    [TURN_2, TRACE_OTLP],
  ]);
});

test("a search step's query and the turn page", { skip }, async () => {
  const content = await same("loadStepContent", () =>
    loadStepContent(
      PROJECT,
      { eventIds: [CALL_1], searchEventId: SEARCH } as Parameters<typeof loadStepContent>[1],
      { readContent: true },
      db,
    ),
  );
  assert.equal(content?.query, "flights to lisbon");
  const detail = await same("loadTurnDetail", () => loadTurnDetail(PROJECT, TURN_1, db));
  assert.ok(detail);
  assert.ok(JSON.stringify(detail).includes("flights to lisbon"));
  assert.ok(JSON.stringify(detail).includes("rate limited"));
});

async function same<T>(label: string, read: () => Promise<T>): Promise<T> {
  const pg = await withTelemetryReads("postgres", read);
  const fromCh = await withTelemetryReads("clickhouse", () => {
    assert.equal(telemetryReadStore(), "clickhouse");
    return read();
  });
  assert.deepEqual(fromCh, pg, label);
  return pg;
}

/**
 * Session s1: turn 1 on the runtime lane (a search with its query, a failed tool call and a step
 * whose event is pruned), turn 2 an OTLP turn. An event of another project has the same trace.
 */
async function seed(): Promise<void> {
  const call = JSON.stringify({
    provider: "anthropic",
    model: "m",
    ts: "x",
    messages: [{ role: "user", content: "Book a flight to Lisbon" }],
    input_message_count: 1,
  });
  const span = (trace: string, id: string, at: string) =>
    `(gen_random_uuid(), '${PROJECT}', '${trace}', '${id}', null, 'root', 1, 'other', '${at}', '${at}', 1, 1, '{}')`;
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Org', 'org');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'A', 'a'), ('${OTHER_PROJECT}', '${ORG}', 'B', 'b');
    insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, ended_by, started_at, ended_at, last_received_at, abandoned, re_search_count) values
      ('${TURN_1}', '${PROJECT}', 's1', 'declared:1', 'declared', 'runtime', 'closed', 'next_turn', '2026-10-20T10:00:00Z', '2026-10-20T10:00:05Z', '2026-10-20T10:00:05Z', false, 0),
      ('${TURN_2}', '${PROJECT}', 's1', 'otlp:${TRACE_OTLP}', 'otlp', 'otlp', 'closed', 'idle', '2026-10-20T10:05:00Z', '2026-10-20T10:05:02Z', '2026-10-20T10:05:02Z', false, 0);
    insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id, occurred_at, received_at, search_type, hit_count, hit_ids, took_ms, target_id) values
      ('${TURN_1}', '${PROJECT}', 1, 'search', 'search', '${SEARCH}', '2026-10-20T10:00:02Z', '2026-10-20T10:00:02Z', 'search', 1, '{search_flights}', 400, null),
      ('${TURN_1}', '${PROJECT}', 2, 'invoke', 'invoke_error', '${INVOKE}', '2026-10-20T10:00:03Z', '2026-10-20T10:00:03Z', null, null, null, 120, 'search_flights'),
      ('${TURN_1}', '${PROJECT}', 3, 'search', 'search', '${PRUNED}', '2026-10-20T10:00:04Z', '2026-10-20T10:00:04Z', 'search', 0, '{}', 50, null);
    insert into trace_events (id, project_id, type, client_event_id, session_id, trace_id, span_id, occurred_at, received_at, query, tool_id, error_message, took_ms, hit_count, cost_usd, ingest_source, payload) values
      ('${SEARCH}', '${PROJECT}', 'search', 'c1', 's1', '${TRACE_RUNTIME}', '0000000000000011', '2026-10-20T10:00:02.123456Z', '2026-10-20T10:00:02.5Z', 'flights to lisbon', null, null, 400, 1, 0.0125, 'runtime', '{"query": "flights to lisbon", "hits": [{"id": "search_flights", "score": 1.5}]}'),
      ('${INVOKE}', '${PROJECT}', 'invoke_error', 'c2', 's1', '${TRACE_RUNTIME}', '0000000000000012', null, '2026-10-20T10:00:03Z', null, 'search_flights', 'rate limited', 120, null, null, 'runtime', '{"tool": "search_flights"}'),
      ('${FOREIGN}', '${OTHER_PROJECT}', 'search', 'c3', 's1', '${TRACE_RUNTIME}', null, '2026-10-20T10:00:02Z', '2026-10-20T10:00:02Z', 'other', null, null, 1, 0, null, 'runtime', '{}');
    insert into events (id, project_id, trace_id, occurred_at, model, finish_reason, input_tokens, output_tokens, cached_tokens, cost_usd, latency_ms, payload) values
      ('${CALL_1}', '${PROJECT}', '${TRACE_RUNTIME}', '2026-10-20T10:00:00.500Z', 'm', 'stop', 100, 10, 0, 0.001, 100, '${call}');
    insert into otel_spans (id, project_id, trace_id, span_id, parent_span_id, name, kind, span_class, started_at, ended_at, duration_ms, status_code, attributes) values
      ${span(TRACE_RUNTIME, "0000000000000001", "2026-10-20T10:00:00Z")},
      ${span(TRACE_OTLP, "0000000000000002", "2026-10-20T10:05:00Z")};
  `);
}
