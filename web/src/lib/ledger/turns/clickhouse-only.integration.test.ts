import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { resetConfigForTests } from "@/config";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import { consolidateTraceEvents } from "@/lib/ingest/trace-events/consolidate";
import type { ParsedHit, ParsedTraceEvent } from "@/lib/ingest/trace-events/parse";
import "@/lib/ingest/trace-events/clickhouse-write";
import { backfillTurnSources } from "@/lib/ledger/turns/backfill-sources";
import { type BuildJobDeps, buildProjectTraceTurns } from "@/lib/ledger/turns/build-job";
import { chTimeParam } from "@/lib/ledger/turns/clickhouse-reads";
import { writeTurnTracesToClickHouse } from "@/lib/ledger/turns/clickhouse-write";
import {
  closeIdleTraceTurns,
  countUnbuiltTurnEvents,
  getTraceTurnsCursor,
  listProjectsDueTraceTurnBuild,
  listTurnEventHits,
  listTurnEventsPage,
  loadReloadableTurns,
  loadRunTraceTurns,
  writeTurnPage,
} from "@/lib/ledger/turns/queries";
import { chRows, ch as chSql } from "@/lib/platform/clickhouse/read-sql";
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

/**
 * RTL-2271: the turn ledger builds from trace events that are in ClickHouse alone
 * (`telemetry.clickhouse.only`). The ledger stays in Postgres and is the same as with the setting
 * off, in one batch or in three, with a batch sent twice, after a failed build, and with the turn
 * sources and each trace's task list (`trace_tasks`). Against `TEST_CLICKHOUSE_URL`; without it,
 * nothing runs here.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";
const T0 = Date.now() - 2 * 3_600_000;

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

/** Runs `work` with the setting off and then on, each on a new database; both answers. */
async function bothWays<T>(work: (db: Db, only: boolean) => Promise<T>): Promise<[T, T]> {
  const out: T[] = [];
  for (const only of [false, true]) {
    const db = await setup();
    setOnly(only);
    try {
      out.push(await work(db, only));
    } finally {
      setOnly(false);
    }
  }
  return out as [T, T];
}

for (const way of ["one batch", "three batches", "three batches, one sent twice"] as const) {
  test(`with the setting on, the ledger of a session is the one of the setting off: ${way}`, {
    skip,
  }, async () => {
    const [off, on] = await bothWays(async (db, only) => {
      const events = session();
      const batches =
        way === "one batch" ? [events] : [events.slice(0, 3), events.slice(3, 6), events.slice(6)];
      if (way === "three batches, one sent twice") batches.splice(2, 0, batches[1] ?? []);
      for (const batch of batches) {
        await consolidateTraceEvents(P, batch, db);
        await build(db);
      }
      if (only) {
        const [row] = await selectRows<{ n: number }>(
          db,
          sql`select count(*)::int as n from trace_events`,
        );
        assert.equal(row?.n, 0, "Postgres holds no event");
      }
      assert.equal((await countUnbuiltTurnEvents(P, new Date(T0 - 60_000), 100, db)) > 0, true);
      return ledger(db);
    });
    assert.ok(off.turns.length >= 2, "the session makes turns");
    assert.ok(off.steps.length >= 5, "with their steps");
    assert.deepEqual(on, off);
  });
}

test("with the setting on, a failed build after a stored batch is repaired by the next run, with no lost turn", {
  skip,
}, async () => {
  const [off, on] = await bothWays(async (db) => {
    const events = session();
    await consolidateTraceEvents(P, events.slice(0, 5), db);
    await assert.rejects(
      build(db, {
        writePage: async () => {
          throw new Error("the database went away");
        },
      }),
      /went away/,
    );
    assert.equal(await getTraceTurnsCursor(P, db), null, "the cursor did not move");
    await consolidateTraceEvents(P, events.slice(5), db);
    await build(db);
    return ledger(db);
  });
  assert.ok(off.turns.length >= 2);
  assert.deepEqual(on, off);
});

test("with the setting on, the turn sources, their backfill and the task lists are the ones of the setting off", {
  skip,
}, async () => {
  const [off, on] = await bothWays(async (db) => {
    await insertOtelSpans(
      P,
      [
        span(1, "t1", { agentKey: "planner" }),
        span(2, "t1", { agentKey: "writer", parentSpanId: "p" }),
        span(3, "t2", { mcpServer: "weather" }),
      ],
      db,
    );
    await consolidateTraceEvents(P, session(), db);
    await build(db);
    const built = (await ledger(db)).turns;
    // The sources of older turns: emptied, then filled again by `backfill_turn_sources`.
    await db.execute(sql`update trace_turns set agent_key = null, mcp_server = null`);
    const backfill = await backfillTurnSources(P, null, { db });
    const filled = (await ledger(db)).turns;
    // A task named on the turns: each trace's task list follows.
    await db.execute(sql`update trace_turns set workflow_id = 'order-sync'`);
    const ids = await selectRows<{ id: string }>(db, sql`select id::text as id from trace_turns`);
    await writeTurnTracesToClickHouse(
      db,
      P,
      ids.map((row) => row.id),
    );
    return {
      built,
      backfill,
      filled,
      tasks: await chRowsOf(
        "SELECT * EXCEPT (version, updated_at) FROM trace_tasks FINAL ORDER BY trace_id",
      ),
      toolCalls: await chRowsOf(
        "SELECT * EXCEPT (version, received_at) FROM tool_calls FINAL ORDER BY id",
      ),
      due: await listProjectsDueTraceTurnBuild(db, { now: new Date(), idleCloseMs: 1 }),
    };
  });
  assert.ok(
    off.built.some((turn) => turn.agent_key === "planner"),
    "a turn takes its agent from its trace's root span",
  );
  assert.deepEqual(off.filled, off.built, "the backfill gives the build's sources back");
  assert.deepEqual(
    off.tasks.map((row) => row.trace_id),
    ["t1", "t2"],
  );
  assert.ok(off.toolCalls.length > 0);
  assert.deepEqual(on, off);
});

// --- the build ---------------------------------------------------------------------------------------

async function build(db: Db, overrides: Partial<BuildJobDeps> = {}): Promise<void> {
  await buildProjectTraceTurns(P, {
    now: () => new Date(Date.now() + 10_000),
    getCursor: (p) => getTraceTurnsCursor(p, db),
    listEvents: (p, since, _db, limit) => listTurnEventsPage(p, since, db, limit, { waitMs: 0 }),
    listHits: (ids) => listTurnEventHits(ids, db),
    loadTurns: (p, sessions, keys, reach) => loadReloadableTurns(p, sessions, keys, reach, db),
    loadRunTurns: (p, traceIds, runIds) => loadRunTraceTurns(p, traceIds, runIds, db),
    writePage: (input) => writeTurnPage(input, db),
    closeIdle: (p, before, now) => closeIdleTraceTurns(p, before, now, db),
    enqueueBuild: async () => null,
    enqueueReading: async () => null,
    onBacklogDrained: async () => null,
    onBacklogProgress: async () => null,
    observability: { trackSystemEvent: async () => {} },
    salt: "test-salt",
    ...overrides,
  } as Partial<BuildJobDeps>);
}

/** The ledger without what differs by run: ids, receipt and update times. */
async function ledger(db: Db) {
  const turns = await selectRows<Record<string, unknown>>(
    db,
    sql`select session_id, source_id, turn_key, turn_source, lane, end_user_key, status, ended_by,
        started_at::text as started_at, ended_at::text as ended_at, search_count, invoke_count,
        error_count, distinct_tools, re_search_count, hits_total, abandoned, detour, first_try,
        clock_suspect, agent_key, mcp_server
      from trace_turns order by session_id, started_at, turn_key`,
  );
  const steps = await selectRows<Record<string, unknown>>(
    db,
    sql`select t.session_id, t.turn_key, s.ordinal, s.kind, s.event_type,
        s.trace_event_id::text as trace_event_id, s.end_trace_event_id::text as end_trace_event_id,
        s.declared, s.occurred_at::text as occurred_at, s.end_occurred_at::text as end_occurred_at,
        s.gap_ms, s.search_ordinal, s.search_type, s.query_hash, s.top_k, s.hit_count, s.hit_ids,
        s.hit_scores, s.target_type, s.target_id, s.invocation_id, s.outcome, s.took_ms,
        s.offered_by_ordinal, s.offered_search_ordinal, s.offered_rank, s.first_search_rank
      from trace_turn_steps s join trace_turns t on t.id = s.turn_id
      order by t.session_id, t.started_at, t.turn_key, s.ordinal`,
  );
  return { turns, steps };
}

// --- fixtures ----------------------------------------------------------------------------------------

/** Two sessions: searches, invokes and an error, over a few seconds. */
function session(): ParsedTraceEvent[] {
  const hits = (...ids: string[]) =>
    ids.map((targetId, rank) => ({
      rank,
      targetType: "tool" as const,
      targetId,
      score: 1 - rank / 10,
    }));
  return [
    event("e1", "search", 0, { query: "weather", hits: hits("get_weather", "search_web") }),
    event("e2", "invoke_start", 1, { toolId: "get_weather", invocationId: "i1" }),
    event("e3", "invoke_end", 2, { toolId: "get_weather", invocationId: "i1", tookMs: 120 }),
    event("e4", "search", 3, { query: "news", hits: hits("search_web") }),
    event("e5", "invoke_error", 4, {
      toolId: "search_web",
      invocationId: "i2",
      errorMessage: "timeout",
    }),
    event("e6", "search", 5, {
      sessionId: "s-2",
      traceId: "t2",
      query: "rain",
      hits: hits("get_weather"),
    }),
    event("e7", "invoke_end", 6, {
      sessionId: "s-2",
      traceId: "t2",
      toolId: "get_weather",
      invocationId: "i3",
      tookMs: 80,
    }),
    // A new turn of the first session, past the idle gap.
    event("e8", "search", 30 * 60, { query: "weather again", hits: hits("get_weather") }),
  ];
}

function event(
  clientEventId: string,
  type: string,
  atSeconds: number,
  overrides: Partial<ParsedTraceEvent> & { hits?: unknown[] } = {},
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
    occurredAt: new Date(T0 + atSeconds * 1_000),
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
    endUserId: "user-1",
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
    payload: {},
    ...overrides,
    hits: (overrides.hits ?? []) as ParsedHit[],
  } as ParsedTraceEvent;
}

function span(n: number, traceId: string, overrides: Partial<NewOtelSpan> = {}): NewOtelSpan {
  const startedAt = new Date(T0 + n * 100);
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
    endedAt: new Date(startedAt.getTime() + 50),
    durationMs: 50,
    statusCode: 1,
    attributes: {},
    ...overrides,
  };
}

// --- helpers -----------------------------------------------------------------------------------------

async function chRowsOf(query: string): Promise<Record<string, unknown>[]> {
  const result = await ch.client.query({ query, format: "JSONEachRow" });
  return result.json();
}

async function setup(): Promise<Db> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${P}', '${ORG}', 'Agent', 'agent');
  `);
  for (const table of [
    "trace_events",
    "trace_event_hits",
    "tool_calls",
    "trace_tasks",
    "spans",
    "traces",
  ])
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  return drizzle(client, { schema }) as unknown as Db;
}

test("a build behind a writer of unknown start reads no event, and does not fail", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  // The horizon is then Postgres's `-infinity` (`turnEventsHorizon`), which ClickHouse cannot parse.
  const [row] = await chRows<{ before: number }>(
    ch.client,
    chSql`SELECT toDateTime64('1970-01-02', 6, 'UTC') < ${chTimeParam("-infinity")} AS before`,
  );
  assert.equal(Number(row?.before), 0);
});
