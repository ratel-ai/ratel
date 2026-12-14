import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { deterministicEventId, parseTraceEvents } from "@/lib/ingest/trace-events/parse";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import { telemetryReadStore, withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { IntentGraphDocument } from "@/lib/readings/intent-types/wire";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { readBreakdownInput, resetBreakdownCache } from "./breakdown-queries";
import { loadAskOutcomes, resetAskOutcomeCache } from "./map/queries";
import { loadExampleAsks } from "./topics-examples";

/**
 * The Intents pages' reads of trace events give the same answer from ClickHouse as from Postgres
 * (RTL-2267): the breakdown's first search of a turn, the Topics examples' first prompt of a
 * trace, and the map's ask outcomes (a search's query and first hit). Events are seeded in
 * Postgres and reach ClickHouse through the backfill. Without `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const AT = "2026-10-19T10:00:00Z";
const NOW = new Date("2026-10-20T12:00:00Z");
const MAP_NOW = new Date("2026-10-18T12:00:00Z");

let client: PGlite;
let db: BoundReadDb;
let ch: RqlTestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (skip) return;
  client = await createMigratedPGlite();
  db = drizzle(client, { schema }) as unknown as BoundReadDb;
  await seed();
  ch = await createRqlTestClickHouse();
  await backfillToClickHouse(ch, db, [PROJECT], NOW.getTime());
  restore = await setClickHouseForWrites(ch.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
  await client.close();
});

test("the breakdown reads each search turn's first search with a query", { skip }, async () => {
  const input = await same(
    "readBreakdownInput",
    async () => {
      const read = await readBreakdownInput(PROJECT, { now: NOW }, db);
      return read.asks.map((ask) => [ask.topicId, ask.clusters]).sort();
    },
    resetBreakdownCache,
  );
  assert.deepEqual(input, [
    ["delivery", ["dddddddd-0000-4000-8000-000000000001"]],
    ["schedule", ["dddddddd-0000-4000-8000-000000000002"]],
  ]);
});

test("the Topics examples read a trace's first prompt", { skip }, async () => {
  const asks = await same("loadExampleAsks", () =>
    loadExampleAsks(PROJECT, ["trace:tr-1", "trace:tr-none"], db as never),
  );
  assert.deepEqual(
    asks.map((ask) => ask.text),
    ["is the pour on track"],
  );
});

test("the map's ask outcomes read each search's query and first hit", { skip }, async () => {
  const reading = await same(
    "loadAskOutcomes",
    () =>
      loadAskOutcomes(
        {
          projectId: PROJECT,
          graphKey: "cloud",
          rev: 9,
          keep: new Set(["intent_orders"]),
          cloudGraphKeys: ["cloud"],
          now: MAP_NOW,
        },
        db,
      ),
    resetAskOutcomeCache,
  );
  assert.deepEqual(reading.outcomes, [
    { clusterId: "intent_orders", ranked: 2, firstTry: 1, shaped: 0 },
  ]);
});

async function same<T>(label: string, read: () => Promise<T>, reset?: () => void): Promise<T> {
  reset?.();
  const pg = await withTelemetryReads("postgres", read);
  reset?.();
  const fromCh = await withTelemetryReads("clickhouse", () => {
    assert.equal(telemetryReadStore(), "clickhouse");
    return read();
  });
  assert.deepEqual(fromCh, pg, label);
  return pg;
}

/**
 * A search turn whose first search has no query (the second one is its ask), a trace with two
 * prompts (the earlier one is its example), and two map searches: one served its tool first.
 */
async function seed(): Promise<void> {
  const S0 = "aaaaaaaa-0000-4000-8000-000000000000";
  const S1 = "aaaaaaaa-0000-4000-8000-000000000001";
  const P1 = "aaaaaaaa-0000-4000-8000-000000000004";
  const P2 = "aaaaaaaa-0000-4000-8000-000000000005";
  const TURN = "bbbbbbbb-0000-4000-8000-000000000001";
  const OTLP_TURN = "bbbbbbbb-0000-4000-8000-000000000003";
  const G1 = "cccccccc-0000-4000-8000-000000000001";
  const C1 = "dddddddd-0000-4000-8000-000000000001";
  const C2 = "dddddddd-0000-4000-8000-000000000002";
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Site', 'site');
    insert into trace_events (id, project_id, type, client_event_id, received_at, occurred_at, payload, session_id, query, trace_id, ingest_source) values
      ('${S0}', '${PROJECT}', 'search', 's0', '${AT}', '${AT}', '{}', 's-r', ' ', null, 'runtime'),
      ('${S1}', '${PROJECT}', 'search', 's1', '${AT}', '${AT}', '{}', 's-r', 'check po-1', null, 'runtime'),
      ('${P1}', '${PROJECT}', 'otlp_model_call', 'p1', '${AT}', '2026-10-19T10:01:00Z', '{"prompt":"is the pour on track"}', null, null, 'tr-1', 'otlp'),
      ('${P2}', '${PROJECT}', 'otlp_model_call', 'p2', '${AT}', '2026-10-19T10:05:00Z', '{"prompt":"a later prompt"}', null, null, 'tr-1', 'otlp');
    insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, started_at, ended_at, last_received_at) values
      ('${TURN}', '${PROJECT}', 's-r', 'inferred:${S0}', 'inferred', 'runtime', 'closed', '${AT}', '${AT}', '${AT}'),
      ('${OTLP_TURN}', '${PROJECT}', 'conv-1', 'otlp:tr-1', 'otlp', 'otlp', 'closed', '${AT}', '${AT}', '${AT}');
    insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id, occurred_at, received_at) values
      ('${TURN}', '${PROJECT}', 1, 'search', 'search', '${S0}', '${AT}', '${AT}'),
      ('${TURN}', '${PROJECT}', 2, 'search', 'search', '${S1}', '${AT}', '${AT}');
    insert into trace_turn_topics (turn_id, project_id, topic_id, verdict, ask_source, started_at) values
      ('${TURN}', '${PROJECT}', 'delivery', 'topic', 'search', '${AT}'),
      ('${OTLP_TURN}', '${PROJECT}', 'schedule', 'topic', 'prompt', '${AT}');
    insert into intent_clusters (id, project_id, level, label, children) values
      ('${G1}', '${PROJECT}', 1, 'Check delivery', '["${C1}","${C2}"]'::jsonb);
    insert into intent_clusters (id, project_id, level, parent_id, label, members) values
      ('${C1}', '${PROJECT}', 0, '${G1}', 'check po-1', '["check po-1"]'::jsonb),
      ('${C2}', '${PROJECT}', 0, '${G1}', 'is the pour on track', '["is the pour on track"]'::jsonb);
    insert into intent_cluster_assignments (project_id, trace_event_id, ask_index, cluster_id, kind, session_id, turn_id, trace_id, occurred_at) values
      ('${PROJECT}', '${S1}', 0, '${C1}', 'search', 's-r', null, null, '${AT}'),
      ('${PROJECT}', '${P1}', 0, '${C2}', 'prompt', 'tr-1', 'tr-1', 'tr-1', '${AT}');
    insert into intent_engine_state (project_id) values ('${PROJECT}');
    insert into trace_topics (project_id, topic_id, name, input_hash) values
      ('${PROJECT}', 'delivery', 'Delivery status', 'h1'), ('${PROJECT}', 'schedule', 'Schedule status', 'h2');
  `);
  const document: IntentGraphDocument = {
    v: 1,
    built_from_ts: MAP_NOW.getTime() - 86_400_000,
    rev: 9,
    intents: [
      {
        id: "intent_orders",
        label: "find an order",
        terms: ["find", "order"],
        members: ["find an order", "find order 1042"],
        support: 20,
        tools: { lookup_order: 20 },
        skills: {},
      },
    ],
  };
  await client.query(
    `insert into intent_graphs (project_id, graph_key, producer, document, rev, schema_version, built_from_ts, cluster_count, byte_size, content_hash)
     values ($1, 'cloud', 'cloud', $2, 9, 1, now(), 1, 100, 'h')`,
    [PROJECT, JSON.stringify(document)],
  );
  const searches = [
    { query: "find an order", first: "lookup_order" },
    { query: "find order 7", first: "stripe_list_invoices" },
  ];
  for (const [index, { query, first }] of searches.entries()) {
    const eventId = `map-search-${index}`;
    const { valid } = parseTraceEvents([
      {
        v: 2,
        ts: MAP_NOW.getTime() - 3_600_000 + index,
        session_id: "s",
        source_id: "agent-app",
        event_id: eventId,
        type: "search",
        query,
        origin: "agent",
        top_k: 2,
        hits: [
          { tool_id: first, score: 0.9 },
          { tool_id: "lookup_order", score: 0.5 },
        ],
        turn_id: `t-${index}`,
      },
    ]);
    await insertTraceEvents(
      PROJECT,
      valid.map((event) => ({ ...event, ingestSource: "runtime" as const })),
      db as never,
    );
    await client.query(
      `insert into intent_graph_shadow_turns (project_id, graph_key, search_event_id, occurred_at, plain_ids, boosted_ids, live, invoked_tool_id)
       values ($1, 'cloud', $2, $3, '[]', '[]', false, 'lookup_order')`,
      [PROJECT, deterministicEventId(PROJECT, eventId), new Date(MAP_NOW.getTime() - 3_600_000)],
    );
  }
}
