import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import "@/lib/ingest/otlp/clickhouse-write";
import {
  insertEventsWithMetrics,
  insertOtelLogs,
  insertOtelSpans,
} from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import "@/lib/ingest/trace-events/clickhouse-write";
import { parseTraceEvents } from "@/lib/ingest/trace-events/parse";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import "@/lib/ledger/turns/clickhouse-write";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import "@/lib/synthesis/traces/clickhouse-write";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import "@/lib/views/scorers/clickhouse-write";
import { createScorer, insertTraceScores } from "@/lib/views/scorers/store";
import { checkDraft } from "@/lib/views/scorers/test-support";
import { backfillState, runBackfills, startBackfill, telemetryTables } from "./backfill";
import { deleteExpired, deleteRemovedProjects, reconcile } from "./reconcile";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  type TestClickHouse,
  useClickHouseForWrites,
} from "./test-support";
import { selectRows } from "./write";

/**
 * The backfill, the reconcile and the deletes beside the dual write to ClickHouse (ADR-0024), with
 * every one of the eight tables, on Postgres (PGlite) and the ClickHouse of `TEST_CLICKHOUSE_URL`;
 * without it, nothing runs here. The seeds stand for history from before the dual write: they are
 * written with no ClickHouse URL, so only the backfill brings them to ClickHouse.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";
const Q = "33333333-3333-4333-8333-333333333333";
/** "Today" of the tests: the backfill goes from here back to the oldest day. */
const NOW = Date.UTC(2026, 11, 4, 12);
type Db = ReturnType<typeof getDb>;

let ch: TestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (CLICKHOUSE_SKIP) return;
  ch = await createTestClickHouse();
  restore = await useClickHouseForWrites(ch.settings, null);
});

after(async () => {
  if (CLICKHOUSE_SKIP) return;
  await restore();
  await ch.drop();
});

const skip = CLICKHOUSE_SKIP;

test("each of the eight tables is registered for the backfill", () => {
  assert.deepEqual(
    telemetryTables()
      .map((table) => table.copy.table)
      .sort(),
    ["logs", "model_calls", "scorers", "scores", "spans", "tool_calls", "trace_tasks", "traces"],
  );
});

test("the backfill of a project from an empty ClickHouse gives the rows of Postgres", {
  skip,
}, async () => {
  const db = await setup();
  await seed(db);
  await backfill(db, P);
  await assertSame(db, P);
  assert.equal((await backfillState(db, P))?.nextDay, null);
});

test("the backfill repairs a wrong ClickHouse: missing, changed, extra and older rows", {
  skip,
}, async () => {
  const db = await setup();
  await seed(db);
  await backfill(db, P);
  // Wrong: a span gone, a span changed, a trace that Postgres never had, a log on an older day.
  await ch.client.command({ query: `DELETE FROM spans WHERE span_id = '${spanId(2)}'` });
  await ch.client.command({
    query: `INSERT INTO spans (project_id, trace_id, span_id, id, name, started_at, ended_at, model, version)
      SELECT project_id, trace_id, span_id, id, name, started_at, ended_at, 'wrong', version + 1
      FROM spans FINAL WHERE span_id = '${spanId(1)}'`,
  });
  await ch.client.insert({
    table: "traces",
    format: "JSONEachRow",
    values: [
      {
        project_id: P,
        trace_id: "ghost",
        started_at: "2026-12-02 00:00:00",
        updated_at: "2026-12-02 00:00:00",
        version: 1,
      },
    ],
  });
  await ch.client.insert({
    table: "logs",
    format: "JSONEachRow",
    values: [
      {
        project_id: P,
        occurred_at: "2026-11-20 00:00:00",
        trace_id: "",
        id: "old",
        event_name: "x",
        received_at: "2026-11-20 00:00:00",
        version: 1,
      },
    ],
  });
  await backfill(db, P);
  await assertSame(db, P);
});

test("a stopped backfill goes on from the day where it stopped, while new writes arrive", {
  skip,
}, async () => {
  const db = await setup();
  await seed(db);
  const state = await startBackfill(ch.client, db, P, NOW);
  assert.equal(state.newestDay, "2026-12-04");
  assert.equal(state.oldestDay, "2026-12-01");
  // A clock that runs out after the first day: the run stops there.
  let ticks = 0;
  await runBackfills(ch.client, db, { timeBudgetMs: 1, now: () => (ticks++ < 2 ? 0 : 1) });
  assert.equal((await backfillState(db, P))?.nextDay, "2026-12-03");

  // New spans arrive while it runs, and the dual write stores them in both.
  const back = await useClickHouseForWrites(ch.settings);
  try {
    await insertOtelSpans(P, [span(9, "t9", "2026-12-02T08:00:00Z")], db);
  } finally {
    await back();
  }
  const written = await ch.client.query({
    query: `SELECT count() AS n FROM spans FINAL WHERE id = '${uuid(9)}'`,
    format: "JSONEachRow",
  });
  assert.deepEqual(await written.json(), [{ n: 1 }], "the new span is in ClickHouse at once");

  await runBackfills(ch.client, db);
  assert.equal((await backfillState(db, P))?.nextDay, null);
  await assertSame(db, P);
});

test("the reconcile logs nothing for equal stores, and logs and repairs a day that differs", {
  skip,
}, async () => {
  const db = await setup();
  await seed(db);
  await backfill(db, P);
  const logged: Record<string, unknown>[] = [];
  const log = (_: string, fields: Record<string, unknown>) => {
    logged.push(fields);
  };
  const window = { from: "2026-11-01", to: "2026-12-05", projectIds: [P], log };
  assert.deepEqual((await reconcile(ch.client, db, window)).differences, []);
  assert.deepEqual(logged, []);

  await ch.client.command({ query: `DELETE FROM scores WHERE trace_id = 't2'` });
  const found = await reconcile(ch.client, db, window);
  assert.deepEqual(logged, [
    { projectId: P, table: "scores", day: "2026-12-02", postgres: 1, clickhouse: 0 },
  ]);
  assert.equal(found.repaired, 1);
  await assertSame(db, P);
  assert.deepEqual((await reconcile(ch.client, db, window)).differences, []);
});

test("the retention deletes expired rows outside held projects; a deleted project loses its rows", {
  skip,
}, async () => {
  const db = await setup();
  await seed(db);
  await seed(db, Q);
  await backfill(db, P);
  await backfill(db, Q);
  // Q is on hold: its rows stay, however old.
  await db.execute(sql`insert into org_holds (project_id) values (${Q}::uuid)`);
  // Every seeded span was received on 2026-12-01..03; 30 days later they are past the retention.
  await deleteExpired(ch.client, db, Date.UTC(2027, 3, 1));
  assert.equal(await chCount("spans", P), 0);
  assert.equal(await chCount("logs", P), 0);
  assert.equal(await chCount("traces", P), 0);
  assert.ok((await chCount("spans", Q)) > 0);
  assert.ok((await chCount("traces", Q)) > 0);
  // A table Postgres keeps (scores) keeps its rows.
  assert.ok((await chCount("scores", P)) > 0);

  await db.execute(sql`insert into telemetry_project_deletes (project_id) values (${Q}::uuid)`);
  assert.equal(await deleteRemovedProjects(ch.client, db), 1);
  for (const table of telemetryTables()) {
    assert.equal(await chCount(table.copy.table, Q), 0, table.copy.table);
  }
});

async function backfill(db: Db, projectId: string): Promise<void> {
  await startBackfill(ch.client, db, projectId, NOW);
  await runBackfills(ch.client, db, { projectId });
}

async function chCount(table: string, projectId: string): Promise<number> {
  const result = await ch.client.query({
    query: `SELECT count() AS n FROM ${table} FINAL WHERE project_id = '${projectId}'`,
    format: "JSONEachRow",
  });
  return Number(((await result.json()) as { n: string }[])[0]?.n);
}

/** What each table is compared on: its key and a column that changes, as text. */
const COMPARED: Record<string, { pg: (p: string) => string; ch: (p: string) => string }> = {
  spans: {
    pg: (p) =>
      `select id::text as k, coalesce(model, '') as a from otel_spans where project_id = '${p}'`,
    ch: (p) => `SELECT id AS k, ifNull(model, '') AS a FROM spans FINAL WHERE project_id = '${p}'`,
  },
  logs: {
    pg: (p) => `select id::text as k, event_name as a from otel_logs where project_id = '${p}'`,
    ch: (p) => `SELECT id AS k, event_name AS a FROM logs FINAL WHERE project_id = '${p}'`,
  },
  traces: {
    pg: (p) =>
      `select trace_id as k, input_tokens::text as a from otel_trace_summaries where project_id = '${p}'`,
    ch: (p) =>
      `SELECT trace_id AS k, toString(input_tokens) AS a FROM traces FINAL WHERE project_id = '${p}'`,
  },
  scores: {
    pg: (p) =>
      `select scorer_id::text || ':' || trace_id as k, value::text as a from trace_scores where project_id = '${p}'`,
    ch: (p) =>
      `SELECT concat(scorer_id, ':', trace_id) AS k, toString(value) AS a FROM scores FINAL WHERE project_id = '${p}'`,
  },
  scorers: {
    pg: (p) => `select id::text as k, name as a from trace_scorers where project_id = '${p}'`,
    ch: (p) => `SELECT scorer_id AS k, name AS a FROM scorers FINAL WHERE project_id = '${p}'`,
  },
  model_calls: {
    pg: (p) =>
      `select id::text as k, coalesce(model, '') as a from events where project_id = '${p}'`,
    ch: (p) =>
      `SELECT id AS k, ifNull(model, '') AS a FROM model_calls FINAL WHERE project_id = '${p}'`,
  },
  tool_calls: {
    pg: (p) => `select id::text as k, tool_id as a from trace_events where project_id = '${p}'
      and type in ('invoke_end', 'invoke_error') and tool_id is not null`,
    ch: (p) => `SELECT id AS k, tool AS a FROM tool_calls FINAL WHERE project_id = '${p}'`,
  },
  trace_tasks: {
    pg: (p) => `select substr(turn_key, 6) as k, workflow_id as a from trace_turns
      where project_id = '${p}' and workflow_id is not null`,
    ch: (p) => `SELECT trace_id AS k, arrayStringConcat(tasks, ',') AS a FROM trace_tasks FINAL
      WHERE project_id = '${p}'`,
  },
};

async function assertSame(db: Db, projectId: string): Promise<void> {
  for (const [table, query] of Object.entries(COMPARED)) {
    const pg = (await selectRows<{ k: string; a: string }>(db, sql.raw(query.pg(projectId))))
      .map((row) => `${row.k}=${row.a}`)
      .sort();
    const result = await ch.client.query({ query: query.ch(projectId), format: "JSONEachRow" });
    const inCh = ((await result.json()) as { k: string; a: string }[])
      .map((row) => `${row.k}=${row.a}`)
      .sort();
    assert.ok(pg.length > 0, `${table}: the fixture has rows`);
    assert.deepEqual(inCh, pg, `${table}: ClickHouse holds the rows of Postgres`);
  }
}

async function setup(): Promise<Db> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${P}', '${ORG}', 'Agent', 'agent'), ('${Q}', '${ORG}', 'Other', 'other');
  `);
  for (const table of Object.keys(COMPARED)) {
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  }
  return drizzle(client, { schema }) as unknown as Db;
}

/** Three days of telemetry in every table, through the write paths and raw SQL (as RQL fixtures). */
async function seed(db: Db, projectId = P): Promise<void> {
  await insertOtelSpans(
    projectId,
    [
      span(1, "t1", "2026-12-01T10:00:00Z", { model: "m-a", inputTokens: 5 }),
      span(2, "t1", "2026-12-01T10:00:01Z", { parentSpanId: spanId(1) }),
      span(3, "t2", "2026-12-02T10:00:00Z", { model: "m-b", inputTokens: 7 }),
      span(4, "t3", "2026-12-03T10:00:00Z"),
    ].map((row) => ({
      ...row,
      projectId,
      id: projectId === P ? row.id : `${row.id.slice(0, -3)}f${row.id.slice(-2)}`,
    })),
    db,
  );
  await insertOtelLogs(
    projectId,
    [1, 2].map((n) => ({
      id: uuid((projectId === P ? 100 : 200) + n),
      projectId,
      receivedAt: new Date(Date.UTC(2026, 11, n, 11)),
      occurredAt: new Date(Date.UTC(2026, 11, n, 11)),
      eventName: "experiment.selected",
      traceId: `t${n}`,
      attributes: {},
    })),
    db,
  );
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  const scorer = await createScorer(projectId, checkDraft({ name: "Fast" }), "u1", db);
  // The fixture's own clock: the scorer was made on its first day.
  await db.execute(
    sql`update trace_scorers set created_at = '2026-12-01T09:00:00Z' where id = ${scorer}::uuid`,
  );
  await insertTraceScores(
    ["t1", "t2"].map((traceId, n) => ({
      scorerId: scorer,
      projectId,
      traceId,
      value: 1,
      passed: true,
      confidence: null,
      traceStartedAt: new Date(Date.UTC(2026, 11, n + 1, 10)),
    })),
    db,
  );
  const at = new Date(Date.UTC(2026, 11, 2, 9));
  await insertEventsWithMetrics(
    projectId,
    [
      {
        event: {
          projectId,
          occurredAt: at,
          model: "gpt-4o",
          dedupeHash: `${projectId}-h1`,
          traceId: "t2",
        },
        metric: {
          eventTime: at,
          tokensByCategory: {
            skills: 0,
            tools: 0,
            history: 3,
            memory: 0,
            user_input: 1,
            unattributed: 0,
          },
          splits: { history_cached: 0, history_uncached: 3, tools_used: 0, tools_unused: 0 },
          categorizerVersion: 1,
        },
      },
    ],
    db,
  );
  const { valid } = parseTraceEvents([
    {
      v: 2,
      ts: Date.UTC(2026, 11, 3, 9),
      session_id: "s",
      source_id: "w",
      event_id: `${projectId}-e1`,
      type: "invoke_end",
      tool_id: "search",
      trace_id: "t3",
    },
  ]);
  await insertTraceEvents(
    projectId,
    valid.map((event) => ({ ...event, ingestSource: "runtime" as const })),
    db as never,
  );
  await db.execute(sql`insert into trace_turns (project_id, session_id, turn_key, turn_source, lane,
      status, started_at, ended_at, last_received_at, workflow_id)
    values (${projectId}::uuid, 's1', 'otlp:t1', 'otlp', 'otlp', 'closed',
      '2026-12-01T10:00:00Z', '2026-12-01T10:01:00Z', now(), 'checkout')`);
}

function span(
  n: number,
  trace: string,
  start: string,
  overrides: Partial<NewOtelSpan> = {},
): NewOtelSpan {
  const startedAt = new Date(start);
  return {
    id: uuid(n),
    projectId: P,
    receivedAt: startedAt,
    traceId: trace,
    spanId: spanId(n),
    parentSpanId: null,
    name: "agent.run",
    kind: 1,
    spanClass: overrides.model ? "llm_call" : "other",
    startedAt,
    endedAt: new Date(startedAt.getTime() + 100),
    durationMs: 100,
    statusCode: 1,
    attributes: {},
    ...overrides,
  };
}

function uuid(value: number): string {
  return `00000000-0000-8000-8000-${value.toString(16).padStart(12, "0")}`;
}

function spanId(value: number): string {
  return value.toString(16).padStart(16, "0");
}
