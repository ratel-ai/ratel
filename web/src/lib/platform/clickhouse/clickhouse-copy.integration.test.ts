import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { resetConfigForTests } from "@/config";
import {
  logsCursorCopy,
  logsOutboxCopy,
  spansCursorCopy,
  spansOutboxCopy,
} from "@/lib/ingest/otlp/clickhouse-write";
import { insertOtelLogs, insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelLog, NewOtelSpan } from "@/lib/ingest/otlp/schema";
import { markChanged } from "@/lib/jobs/telemetry-outbox/outbox";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { tracesOutboxCopy } from "@/lib/synthesis/traces/clickhouse-write";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import { scorersOutboxCopy, scoresOutboxCopy } from "@/lib/views/scorers/clickhouse-write";
import {
  createScorer,
  deleteScorer,
  insertTraceScores,
  setScorerEnabled,
  updateScorer,
} from "@/lib/views/scorers/store";
import { checkDraft } from "@/lib/views/scorers/test-support";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  TEST_CLICKHOUSE_URL,
  type TestClickHouse,
} from "./test-support";
import { copyCursor, copyOutbox, selectRows } from "./write";

/**
 * The copy of spans, logs, trace summaries, scorers and scores from Postgres (PGlite) to
 * ClickHouse (ADR-0024): after inserts, changes in place and deletes, each table holds the rows of
 * its source. Against `TEST_CLICKHOUSE_URL`; without it, nothing runs here.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";

type Db = ReturnType<typeof getDb>;

let ch: TestClickHouse;
const savedUrl = process.env.CLICKHOUSE_URL;

before(async () => {
  if (CLICKHOUSE_SKIP) return;
  // markChanged writes the outbox only with a ClickHouse URL.
  process.env.CLICKHOUSE_URL = TEST_CLICKHOUSE_URL;
  resetConfigForTests();
  ch = await createTestClickHouse();
});

after(async () => {
  if (CLICKHOUSE_SKIP) return;
  if (savedUrl === undefined) delete process.env.CLICKHOUSE_URL;
  else process.env.CLICKHOUSE_URL = savedUrl;
  resetConfigForTests();
  await ch.drop();
});

test("each copied table holds the rows of its source after inserts, changes and deletes", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const db = await setup();

  // Inserts: two traces of spans, two logs, their summaries, two scorers and their scores.
  await insertOtelSpans(
    P,
    [
      span(1, "t1", { model: "m-a", inputTokens: 10 }),
      span(2, "t1", { parentSpanId: spanId(1), inputTokens: 5 }),
      span(3, "t2", { model: "m-b", inputTokens: 7 }),
    ],
    db,
  );
  await insertOtelLogs(P, [log(1, "t1"), log(2, null)], db);
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  const fast = await createScorer(P, checkDraft({ name: "Fast" }), "u1", db);
  const cheap = await createScorer(P, checkDraft({ name: "Cheap" }), "u1", db);
  await insertTraceScores([score(fast, "t1", 1), score(fast, "t2", 0), score(cheap, "t1", 1)], db);
  await copyAll(db);
  await assertSame(db, { spans: 3, logs: 2, traces: 2, scorers: 2, scores: 3 });

  // Changes in place: a span written again (a new received_at), its summary, a scorer renamed and
  // one switched off, and a column a backfill sets without a new received_at.
  await insertOtelSpans(
    P,
    [
      span(3, "t2", {
        model: "m-c",
        inputTokens: 70,
        // A start that moved to another day: another sorting key in ClickHouse.
        startedAt: new Date(Date.UTC(2026, 11, 2, 9)),
        endedAt: new Date(Date.UTC(2026, 11, 2, 9, 0, 1)),
      }),
    ],
    db,
    {
      onConflict: "update",
    },
  );
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  await updateScorer(P, fast, checkDraft({ name: "Faster" }), "u2", db);
  await setScorerEnabled(P, cheap, false, "u2", db);
  await db.transaction(async (tx) => {
    await tx.execute(sql`update otel_spans set agent_key = 'planner' where id = ${uuid(1)}::uuid`);
    await markChanged(tx, "spans", [{ projectId: P, key: uuid(1) }]);
  });
  await copyAll(db);
  await assertSame(db, { spans: 3, logs: 2, traces: 2, scorers: 2, scores: 3 });

  // Deletes: a scorer (its scores go with it) and a span and a log deleted in place.
  await deleteScorer(P, fast, db);
  await db.transaction(async (tx) => {
    await tx.execute(sql`delete from otel_spans where id = ${uuid(2)}::uuid`);
    await markChanged(tx, "spans", [{ projectId: P, key: uuid(2) }]);
    await tx.execute(sql`delete from otel_logs where id = ${uuid(102)}::uuid`);
    await markChanged(tx, "logs", [{ projectId: P, key: uuid(102) }]);
  });
  await copyAll(db);
  await assertSame(db, { spans: 2, logs: 1, traces: 2, scorers: 1, scores: 1 });

  // The outbox is empty once the copies ran.
  const [left] = await selectRows<{ n: number }>(
    db,
    sql`select count(*)::int as n from telemetry_outbox`,
  );
  assert.equal(left?.n, 0);
});

test("a copy written again with an older version does not replace a newer one", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const db = await setup();
  const id = await createScorer(P, checkDraft({ name: "Old" }), "u1", db);
  await copyAll(db);
  await updateScorer(P, id, checkDraft({ name: "New" }), "u1", db);
  await copyAll(db);
  // A slow copy that read the old row before the change writes it now, with its older version.
  await ch.client.insert({
    table: "scorers",
    format: "JSONEachRow",
    values: [
      {
        project_id: P,
        scorer_id: id,
        name: "Old",
        enabled: true,
        created_at: "2026-01-01 00:00:00",
        updated_at: "2026-01-01 00:00:00",
        version: 1,
      },
    ],
  });
  const rows = await chRows(`SELECT name FROM scorers FINAL WHERE scorer_id = '${id}'`);
  assert.deepEqual(rows, [{ name: "New" }]);
});

/** Runs each copy until it is caught up. */
async function copyAll(db: Db): Promise<void> {
  const options = { db, client: ch.client, lagMs: 0 };
  await copyCursor(spansCursorCopy, options);
  await copyOutbox(spansOutboxCopy, options);
  await copyCursor(logsCursorCopy, options);
  await copyOutbox(logsOutboxCopy, options);
  await copyOutbox(tracesOutboxCopy, options);
  await copyOutbox(scorersOutboxCopy, options);
  await copyOutbox(scoresOutboxCopy, options);
}

/** What each table is compared on, in Postgres and in ClickHouse (`FINAL`), as text. */
const COMPARED: Record<string, { pg: string; ch: string }> = {
  spans: {
    pg: `select id::text as k, coalesce(model, '') as a, coalesce(input_tokens, -1)::text as b,
      coalesce(agent_key, '') as c from otel_spans where project_id = '${P}'`,
    ch: `SELECT id AS k, ifNull(model, '') AS a, toString(ifNull(input_tokens, -1)) AS b,
      ifNull(agent_key, '') AS c FROM spans FINAL WHERE project_id = '${P}'`,
  },
  logs: {
    pg: `select id::text as k, event_name as a, coalesce(trace_id, '') as b, '' as c
      from otel_logs where project_id = '${P}'`,
    ch: `SELECT id AS k, event_name AS a, trace_id AS b, '' AS c FROM logs FINAL
      WHERE project_id = '${P}'`,
  },
  traces: {
    pg: `select trace_id as k, input_tokens::text as a,
      to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') as b,
      to_char(started_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') as c
      from otel_trace_summaries where project_id = '${P}'`,
    ch: `SELECT trace_id AS k, toString(input_tokens) AS a, toString(updated_at) AS b,
      toString(started_at) AS c FROM traces FINAL WHERE project_id = '${P}'`,
  },
  scorers: {
    pg: `select id::text as k, name as a, enabled::text as b, '' as c from trace_scorers
      where project_id = '${P}'`,
    ch: `SELECT scorer_id AS k, name AS a, if(enabled, 'true', 'false') AS b, '' AS c
      FROM scorers FINAL WHERE project_id = '${P}'`,
  },
  scores: {
    pg: `select scorer_id::text || ':' || trace_id as k, value::text as a, '' as b, '' as c
      from trace_scores where project_id = '${P}'`,
    ch: `SELECT concat(scorer_id, ':', trace_id) AS k, toString(value) AS a, '' AS b, '' AS c
      FROM scores FINAL WHERE project_id = '${P}'`,
  },
};

type Compared = { k: string; a: string; b: string; c: string };

async function assertSame(db: Db, counts: Record<string, number>): Promise<void> {
  for (const [table, query] of Object.entries(COMPARED)) {
    const pg = sortRows(await selectRows<Compared>(db, sql.raw(query.pg)));
    const inCh = sortRows((await chRows(query.ch)) as Compared[]);
    assert.equal(pg.length, counts[table], `${table}: rows in Postgres`);
    assert.deepEqual(inCh, pg, `${table}: ClickHouse holds the rows of Postgres`);
  }
}

function sortRows(rows: Compared[]): Compared[] {
  return rows
    .map((row) => ({ k: String(row.k), a: String(row.a), b: String(row.b), c: String(row.c) }))
    .sort((x, y) => x.k.localeCompare(y.k));
}

async function chRows(query: string): Promise<Record<string, unknown>[]> {
  const result = await ch.client.query({ query, format: "JSONEachRow" });
  return result.json();
}

async function setup(): Promise<Db> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${P}', '${ORG}', 'Agent', 'agent');
  `);
  // Each test starts from an empty ClickHouse database.
  for (const table of Object.keys(COMPARED)) {
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  }
  return drizzle(client, { schema }) as unknown as Db;
}

function span(n: number, trace: string, overrides: Partial<NewOtelSpan> = {}): NewOtelSpan {
  const startedAt = new Date(Date.UTC(2026, 11, 1, 10, 0, n, 123));
  return {
    id: uuid(n),
    projectId: P,
    receivedAt: new Date(Date.UTC(2026, 11, 1, 10, 0, n)),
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
    attributes: { "gen_ai.request.temperature": 0.2, "app.name": "demo" },
    ...overrides,
  };
}

function log(n: number, trace: string | null): NewOtelLog {
  return {
    id: uuid(100 + n),
    projectId: P,
    receivedAt: new Date(Date.UTC(2026, 11, 1, 10, 1, n)),
    occurredAt: new Date(Date.UTC(2026, 11, 1, 10, 0, n)),
    eventName: "experiment.selected",
    traceId: trace,
    attributes: { arm: "b" },
  };
}

function score(scorerId: string, traceId: string, value: number) {
  return {
    scorerId,
    projectId: P,
    traceId,
    value,
    passed: value === 1,
    confidence: null,
    traceStartedAt: new Date(Date.UTC(2026, 11, 1, 10)),
  };
}

function uuid(value: number): string {
  return `00000000-0000-8000-8000-${value.toString(16).padStart(12, "0")}`;
}

function spanId(value: number): string {
  return value.toString(16).padStart(16, "0");
}
