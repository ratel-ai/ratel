import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { resetConfigForTests } from "@/config";
import { consolidateTraceEvents } from "@/lib/ingest/trace-events/consolidate";
import type { ParsedTraceEvent } from "@/lib/ingest/trace-events/parse";
import "@/lib/ingest/trace-events/clickhouse-write";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "@/lib/platform/clickhouse/test-support";
import { selectRows } from "@/lib/platform/clickhouse/write";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { recordQueryIntentOccurrences } from "@/lib/readings/query-intents/queries";
import { insertAssignments } from "./store";

/**
 * RTL-2297, `telemetry.clickhouse.only` and the intent rows: with the setting on, a trace event
 * is only in ClickHouse, and its intent rows (`intent_cluster_assignments`,
 * `query_intent_occurrences`) still go to Postgres. Their `trace_event_id` must not need a
 * Postgres `trace_events` row. Against `TEST_CLICKHOUSE_URL`; without it, nothing runs here.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";

type Db = ReturnType<typeof getDb>;

let ch: TestClickHouse;
let restore: () => Promise<void>;
const skip = CLICKHOUSE_SKIP;

before(async () => {
  if (skip) return;
  ch = await createTestClickHouse();
  restore = await setClickHouseForWrites(ch.settings);
});

after(async () => {
  if (skip) return;
  setOnly(false);
  await restore();
  await ch.drop();
});

function setOnly(on: boolean): void {
  if (on) process.env.CLICKHOUSE_ONLY = "1";
  else delete process.env.CLICKHOUSE_ONLY;
  resetConfigForTests();
}

test("with the setting on, a trace event that is only in ClickHouse gets its intent rows", {
  skip,
}, async () => {
  const db = await setup();
  const at = new Date(Date.UTC(2026, 11, 1, 10, 0, 0, 250));

  setOnly(true);
  try {
    const { accepted } = await consolidateTraceEvents(P, [searchEvent("q1", at)], db);
    assert.equal(accepted, 1);
    // The Postgres table is left over and empty here, or dropped (a later release).
    const [left] = await selectRows<{ present: boolean }>(
      db,
      sql`select to_regclass('public.trace_events') is not null as present`,
    );
    if (left?.present) {
      const [pg] = await selectRows<{ n: number }>(
        db,
        sql`select count(*)::int as n from public.trace_events`,
      );
      assert.equal(pg?.n, 0, "trace_events has no Postgres row");
    }
    const stored = await ch.client.query({
      query: "SELECT toString(id) AS id FROM trace_events FINAL",
      format: "JSONEachRow",
    });
    const [event] = await stored.json<{ id: string }>();
    assert.ok(event, "ClickHouse holds the trace event");

    const assigned = await insertAssignments(
      P,
      [
        {
          eventId: event.id,
          askIndex: 0,
          clusterUuid: randomUUID(),
          kind: "search",
          text: "weather in rome",
          endUserId: null,
          sessionId: "session-1",
          turnId: null,
          traceId: "t1",
          sourceId: "worker-a",
          at: at.getTime(),
        },
      ],
      db,
    );
    assert.equal(assigned, 1, "intent_cluster_assignments gets the row");

    const recorded = await recordQueryIntentOccurrences(
      P,
      [
        {
          traceEventId: event.id,
          query: "weather in rome",
          occurredAt: at,
          sessionId: "session-1",
          endUserId: null,
          normalizedText: "weather in rome",
          canonicalText: "weather in rome",
        },
      ],
      db,
    );
    assert.equal(recorded.occurrencesAdded, 1, "query_intent_occurrences gets the row");
  } finally {
    setOnly(false);
  }

  const rows = await selectRows<{ assignments: number; occurrences: number }>(
    db,
    sql`select (select count(*)::int from intent_cluster_assignments) as assignments,
               (select count(*)::int from query_intent_occurrences) as occurrences`,
  );
  assert.deepEqual(rows, [{ assignments: 1, occurrences: 1 }]);
});

function searchEvent(clientEventId: string, occurredAt: Date): ParsedTraceEvent {
  return {
    ingestSource: "runtime",
    clientEventId,
    eventId: clientEventId,
    sourceId: "worker-a",
    invocationId: null,
    traceId: "t1",
    spanId: null,
    turnId: null,
    type: "search",
    schemaVersion: 2,
    sessionId: "session-1",
    occurredAt,
    toolId: null,
    skillId: null,
    query: "weather in rome",
    origin: null,
    tookMs: null,
    errorMessage: null,
    topK: 5,
    hitCount: 0,
    server: null,
    searchId: null,
    correlationId: null,
    catalogVersion: null,
    harness: null,
    environment: null,
    endUserId: null,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    payload: { query: "weather in rome" },
    hits: [],
  } as ParsedTraceEvent;
}

async function setup(): Promise<Db> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${P}', '${ORG}', 'Agent', 'agent');
  `);
  for (const table of ["trace_events", "trace_event_hits", "tool_calls"]) {
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  }
  return drizzle(client, { schema }) as unknown as Db;
}
