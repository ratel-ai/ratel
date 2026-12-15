import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { resetConfigForTests } from "@/config";
import { listSkillRunCounts } from "@/lib/ingest/catalogs/queries";
import { listTelemetryDeclaredTools } from "@/lib/ingest/catalogs/telemetry-declared-tools";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import { settleRunSessions } from "@/lib/ingest/otlp/run-sessions";
import { findRuntimeInvokes } from "@/lib/ingest/otlp/runtime-facts-query";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import {
  countRuntimeEvents,
  getRuntimeEvent,
  listRuntimeEventFacets,
  listRuntimeEvents,
  summarizeRuntimeEventClientDrops,
  sumRuntimeEventClientDrops,
} from "@/lib/ingest/runtime-events/queries";
import {
  countRuntimeEventsByTypeAndSubject,
  listToolCallStats,
} from "@/lib/ingest/runtime-events/tool-call-stats";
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
import { backfillSessionUserIds } from "@/lib/synthesis/traces/session-user-backfill";

/**
 * RTL-2270: each read of a stored trace event in the ingest gives the same answer with
 * `telemetry.clickhouse.only` on (the events in ClickHouse alone) as with it off (Postgres). Against
 * `TEST_CLICKHOUSE_URL`; without it, nothing runs here.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";
const NOW = new Date();
const AT = new Date(NOW.getTime() - 3_600_000);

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

/** Runs `work` once with the setting off and once on, each on a new database; both answers. */
async function bothWays<T>(work: (db: Db) => Promise<T>): Promise<[T, T]> {
  const out: T[] = [];
  for (const only of [false, true]) {
    const db = await setup();
    setOnly(only);
    try {
      out.push(await work(db));
    } finally {
      setOnly(false);
    }
  }
  return out as [T, T];
}

/** Without what differs by run: the receipt time and the source's last sighting. */
function stable<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (key, item) =>
      key === "receivedAt" || key === "sourceLastSeenAt" ? undefined : item,
    ),
  ) as T;
}

test("the runtime events, the tool call statistics, the declared tools and the skill runs are the same with the setting on and off", {
  skip,
}, async () => {
  const [off, on] = await bothWays(async (db) => {
    await consolidateTraceEvents(P, fixture(), db);
    const window = { since: new Date(AT.getTime() - 60_000), until: NOW };
    return stable({
      list: await listRuntimeEvents(P, { now: NOW }, db),
      listOfType: await listRuntimeEvents(P, { type: "invoke_end", limit: 2, now: NOW }, db),
      count: await countRuntimeEvents(P, { since: window.since }, db),
      one: await getRuntimeEvent(P, "call-1", db),
      drops: await summarizeRuntimeEventClientDrops(P, {}, db),
      dropped: await sumRuntimeEventClientDrops(P, {}, db),
      facets: (await listRuntimeEventFacets(P, { now: NOW }, db)).types,
      stats: await listToolCallStats(P, window, db),
      byType: await countRuntimeEventsByTypeAndSubject(P, window, db),
      declared: await listTelemetryDeclaredTools(P, { now: NOW }, db),
      skills: await listSkillRunCounts(P, db),
      // In no order on either store.
      invokes: (
        await findRuntimeInvokes(
          P,
          {
            sessionIds: ["s-1"],
            toolIds: ["get_weather", "search_web"],
            from: window.since,
            to: NOW,
          },
          db,
        )
      ).sort((a, b) => a.at.getTime() - b.at.getTime()),
    });
  });
  assert.equal(on.list.length, 7, "the SDK's events");
  assert.equal(on.stats.length, 2);
  assert.deepEqual(
    on.stats.find((stat) => stat.toolId === "get_weather"),
    {
      toolId: "get_weather",
      calls: 3,
      errors: 1,
      p50Ms: 200,
      p95Ms: 290,
      sdkCalls: 2,
      otlpCalls: 1,
    },
  );
  assert.equal(on.dropped, 7);
  assert.deepEqual(
    on.declared.map((tool) => tool.name),
    ["get_weather", "search_web"],
  );
  assert.deepEqual(on, off);
});

test("a run's session is settled the same with the setting on and off", { skip }, async () => {
  const [off, on] = await bothWays(async (db) => {
    await insertOtelSpans(P, [span(1, "t1", "conv-9")], db);
    await consolidateTraceEvents(
      P,
      [
        event("run-1", "agent_run", {
          ingestSource: "otlp",
          sessionId: "t1",
          payload: { has_session: false },
        }),
      ],
      db,
    );
    const settled = await settleRunSessions(P, { traceIds: ["t1"], mapped: false }, db);
    const again = await settleRunSessions(P, { traceIds: ["t1"], mapped: false }, db);
    return { settled, again, session: await sessionOf(db, "run-1") };
  });
  assert.deepEqual(off, { settled: 1, again: 0, session: "conv-9" });
  assert.deepEqual(on, off);
});

test("the session and end user backfill fills the same spans with the setting on and off", {
  skip,
}, async () => {
  const [off, on] = await bothWays(async (db) => {
    await insertOtelSpans(P, [span(1, "t1", null), span(2, "t1", null)], db);
    await consolidateTraceEvents(
      P,
      [
        event("e-1", "turn_start", { sessionId: "conv-1", endUserId: null }),
        event("e-2", "turn_end", { sessionId: "conv-2", endUserId: "user-1" }),
      ],
      db,
    );
    const result = await backfillSessionUserIds(db, { projectId: P, apply: true });
    return { result, spans: await spanSessions(db) };
  });
  assert.equal(off.result.spans, 2);
  assert.deepEqual(off.spans, ["conv-1 user-1", "conv-1 user-1"]);
  assert.deepEqual(on, off);
});

// --- fixtures ----------------------------------------------------------------------------------------

function fixture(): ParsedTraceEvent[] {
  const otlp = { ingestSource: "otlp" as const, sourceId: null };
  return [
    event("call-1", "invoke_end", { toolId: "get_weather", tookMs: 100 }),
    event("call-2", "invoke_error", {
      toolId: "get_weather",
      tookMs: 300,
      errorMessage: "timeout",
      offsetMs: 1_000,
    }),
    event("call-3", "invoke_end", { ...otlp, toolId: "get_weather", tookMs: 200 }),
    event("call-4", "invoke_end", { toolId: "search_web", tookMs: null, sessionId: "s-2" }),
    event("search-1", "search", { query: "weather", hits: [] }),
    event("skill-1", "skill_invoke", { skillId: "triage", offsetMs: 2_000 }),
    event("drop-1", "events_dropped", { payload: { reason: "queue_full", dropped_count: 5 } }),
    event("drop-2", "events_dropped", { payload: { reason: "queue_full", dropped_count: 2 } }),
    event("model-1", "otlp_model_call", {
      ...otlp,
      payload: { menu: ["search_web", "get_weather"] },
    }),
  ];
}

function event(
  clientEventId: string,
  type: string,
  { offsetMs = 0, ...overrides }: Partial<ParsedTraceEvent> & { offsetMs?: number } = {},
): ParsedTraceEvent {
  return {
    ingestSource: "runtime",
    clientEventId,
    eventId: clientEventId,
    sourceId: "worker-a",
    invocationId: null,
    traceId: "t1",
    spanId: null,
    turnId: null,
    type,
    schemaVersion: 2,
    sessionId: "s-1",
    occurredAt: new Date(AT.getTime() + offsetMs),
    toolId: null,
    skillId: null,
    query: null,
    origin: null,
    tookMs: null,
    errorMessage: null,
    topK: null,
    hitCount: null,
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
    payload: {},
    hits: [],
    ...overrides,
  } as ParsedTraceEvent;
}

function span(n: number, traceId: string, sessionId: string | null): NewOtelSpan {
  const startedAt = new Date(AT.getTime() + n * 1_000);
  return {
    id: `00000000-0000-8000-8000-${n.toString(16).padStart(12, "0")}`,
    projectId: P,
    traceId,
    spanId: n.toString(16).padStart(16, "0"),
    parentSpanId: null,
    name: "agent.step",
    kind: 1,
    spanClass: "other",
    startedAt,
    endedAt: new Date(startedAt.getTime() + 100),
    durationMs: 100,
    statusCode: 1,
    attributes: {},
    sessionId,
  };
}

/** The stored session of an event: Postgres with the setting off, ClickHouse with it on. */
async function sessionOf(db: Db, clientEventId: string): Promise<string | null> {
  const [pg] = await selectRows<{ session_id: string | null }>(
    db,
    sql`select session_id from trace_events where client_event_id = ${clientEventId}`,
  );
  if (pg) return pg.session_id;
  const result = await ch.client.query({
    query: `SELECT session_id FROM trace_events FINAL WHERE client_event_id = {id:String}`,
    query_params: { id: clientEventId },
    format: "JSONEachRow",
  });
  const [row] = (await result.json()) as { session_id: string | null }[];
  return row?.session_id ?? null;
}

/** Each span's session and end user: Postgres with the setting off, ClickHouse with it on. */
async function spanSessions(db: Db): Promise<string[]> {
  const pg = await selectRows<{ v: string }>(
    db,
    sql`select concat(session_id, ' ', end_user_id) as v from otel_spans`,
  );
  if (pg.length > 0) return pg.map((row) => row.v).sort();
  const result = await ch.client.query({
    query: `SELECT concat(ifNull(session_id, ''), ' ', ifNull(end_user_id, '')) AS v FROM spans FINAL`,
    format: "JSONEachRow",
  });
  return ((await result.json()) as { v: string }[]).map((row) => row.v).sort();
}

async function setup(): Promise<Db> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${P}', '${ORG}', 'Agent', 'agent');
  `);
  for (const table of ["trace_events", "trace_event_hits", "tool_calls", "spans", "traces"])
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  return drizzle(client, { schema }) as unknown as Db;
}
