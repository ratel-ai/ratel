import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { logsReader, spansReader } from "@/lib/ingest/otlp/clickhouse-write";
import { insertOtelLogs, insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelLog, NewOtelSpan } from "@/lib/ingest/otlp/schema";
import {
  type Deployment,
  drain,
  drainLane,
  envelopeHandler,
  ingestLogs,
  ingestThroughLane,
  ingestTraces,
  logsBody,
  modelCallBody,
  setupDeployment,
  testQueue,
} from "@/lib/ingest/queue/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import "@/lib/synthesis/traces/clickhouse-write";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import {
  createScorer,
  deleteScorer,
  insertTraceScores,
  setScorerEnabled,
  updateScorer,
} from "@/lib/views/scorers/store";
import { checkDraft } from "@/lib/views/scorers/test-support";
import { reconcile } from "./reconcile";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "./test-support";
import { executeAndWrite, selectRows, withClickHouseWrites } from "./write";

/**
 * The dual write of spans, logs, trace summaries, scorers and scores (ADR-0025): each write goes to
 * Postgres (PGlite) and at once to ClickHouse, with no drain tick in between, also after changes in
 * place and deletes; spans and logs reach it on each ingest way. A failed ClickHouse write leaves
 * Postgres as it is, is counted, and the reconcile repairs it. Against `TEST_CLICKHOUSE_URL`;
 * without it, nothing runs here.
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
  await restore();
  await ch.drop();
});

test("each table holds the rows of its source after inserts, changes and deletes, with no tick", {
  skip,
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
  await assertSame(db, { spans: 3, logs: 2, traces: 2, scorers: 2, scores: 3 });

  // Changes in place: a span written again, its summary, a scorer renamed and one switched off,
  // and a column a backfill sets.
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
    { onConflict: "update" },
  );
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  await updateScorer(P, fast, checkDraft({ name: "Faster" }), "u2", db);
  await setScorerEnabled(P, cheap, false, "u2", db);
  await executeAndWrite(
    db,
    spansReader,
    sql`update otel_spans set agent_key = 'planner' where id = ${uuid(1)}::uuid
      returning project_id, id::text as row_key`,
  );
  await assertSame(db, { spans: 3, logs: 2, traces: 2, scorers: 2, scores: 3 });

  // Deletes: a scorer (its scores go with it), a span and a log.
  await deleteScorer(P, fast, db);
  await executeAndWrite(
    db,
    spansReader,
    sql`delete from otel_spans where id = ${uuid(2)}::uuid returning project_id, id::text as row_key`,
  );
  await executeAndWrite(
    db,
    logsReader,
    sql`delete from otel_logs where id = ${uuid(102)}::uuid returning project_id, id::text as row_key`,
  );
  await assertSame(db, { spans: 2, logs: 1, traces: 2, scorers: 1, scores: 1 });
});

test("a row written again with an older version does not replace a newer one", {
  skip,
}, async () => {
  const db = await setup();
  const id = await createScorer(P, checkDraft({ name: "Old" }), "u1", db);
  await updateScorer(P, id, checkDraft({ name: "New" }), "u1", db);
  // A slow writer that read the old row before the change writes it now, with its older version.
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

/**
 * Production, 2026-12-11 (RTL-2227): the cleanup of moved rows read the whole project with FINAL
 * on each write. Now it writes a delete row only for a key whose sorting key really moved.
 */
test("a span or log whose start day changed leaves exactly one live row; a write that moved nothing writes no delete row", {
  skip,
}, async () => {
  const db = await setup();
  await insertOtelSpans(P, [span(1, "t1"), span(2, "t1")], db);
  await insertOtelLogs(P, [log(1, "t1")], db);
  const deleteRows = async (table: string) => {
    const [row] = await chRows(`SELECT countIf(is_deleted = 1) AS n FROM ${table}`);
    return Number(row?.n ?? 0);
  };
  const live = async (table: string, id: string, time: string) =>
    (
      await chRows(
        `SELECT toString(toDate(${time})) AS day FROM ${table} FINAL WHERE id = '${id}' ORDER BY day`,
      )
    ).map((row) => String(row.day));
  const writeSpan = (startedAt: Date) =>
    insertOtelSpans(
      P,
      [span(1, "t1", { startedAt, endedAt: new Date(startedAt.getTime() + 100) })],
      db,
      { onConflict: "update" },
    );

  // Written again as it is, and with a start that moved inside its day: the same sorting key.
  await writeSpan(new Date(Date.UTC(2026, 11, 1, 10, 0, 1, 123)));
  await writeSpan(new Date(Date.UTC(2026, 11, 1, 23, 59, 59)));
  assert.equal(await deleteRows("spans"), 0, "nothing moved: no delete row");
  assert.deepEqual(await live("spans", uuid(1), "started_at"), ["2026-12-01"]);

  // To another day, and on to a third: one live row each time, under the newest day.
  await writeSpan(new Date(Date.UTC(2026, 11, 3, 9)));
  assert.deepEqual(await live("spans", uuid(1), "started_at"), ["2026-12-03"]);
  await writeSpan(new Date(Date.UTC(2026, 11, 2, 9)));
  assert.deepEqual(await live("spans", uuid(1), "started_at"), ["2026-12-02"]);
  assert.equal(await deleteRows("spans"), 2, "one delete row per old key, none written twice");
  assert.deepEqual(await live("spans", uuid(2), "started_at"), ["2026-12-01"]);

  await executeAndWrite(
    db,
    logsReader,
    sql`update otel_logs set occurred_at = '2026-12-04T08:00:00Z' where id = ${uuid(101)}::uuid
      returning project_id, id::text as row_key`,
  );
  assert.deepEqual(await live("logs", uuid(101), "occurred_at"), ["2026-12-04"]);
  assert.equal(await deleteRows("logs"), 1);
  await assertSame(db, { spans: 2, logs: 1, traces: 0, scorers: 0, scores: 0 });
});

test("a transaction that rolls back writes nothing to ClickHouse", { skip }, async () => {
  const db = await setup();
  await assert.rejects(
    withClickHouseWrites(db, () =>
      db.transaction(async (tx) => {
        await insertOtelSpans(P, [span(1, "t1")], tx as never);
        throw new Error("the writer fails after the insert");
      }),
    ),
    /the writer fails/,
  );
  assert.equal(await chCount("spans"), 0);
  await assertSame(db, { spans: 0, logs: 0, traces: 0, scorers: 0, scores: 0 });
});

for (const way of ["direct", "postgres queue", "kafka"] as const) {
  test(`new spans, logs and model calls reach ClickHouse from the ingest write: ${way}`, {
    skip,
  }, async () => {
    await truncate();
    const deployment = await setupDeployment();
    try {
      const sent = { traces: [modelCallBody()], logs: [logsBody()], events: [] };
      if (way === "direct") {
        await ingestTraces(deployment, sent.traces);
        await ingestLogs(deployment, sent.logs);
      } else if (way === "postgres queue") {
        await ingestThroughLane(deployment, sent);
        await drainLane(deployment);
      } else {
        // The Kafka worker's envelope queue, over an in-memory topic (the broker is ADR-0010's).
        const queue = testQueue();
        await ingestTraces(deployment, sent.traces, queue);
        await ingestLogs(deployment, sent.logs, queue);
        await drain(queue, envelopeHandler(deployment), 2);
      }
      await assertStored(deployment);
    } finally {
      await deployment.client.close();
    }
  });
}

test("with ClickHouse stopped, Postgres stores, the failure is counted, and the reconcile repairs it", {
  skip,
}, async () => {
  const db = await setup();
  const back = await setClickHouseForWrites(ch.settings, "http://127.0.0.1:9");
  try {
    await insertOtelSpans(P, [span(1, "t1"), span(2, "t1")], db);
    await insertOtelLogs(P, [log(1, "t1")], db);
  } finally {
    await back();
    await restore();
    restore = await setClickHouseForWrites(ch.settings);
  }
  const [stored] = await selectRows<{ n: number }>(
    db,
    sql`select count(*)::int as n from otel_spans`,
  );
  assert.equal(stored?.n, 2, "Postgres stored the spans");
  assert.equal(await chCount("spans"), 0);
  const failures = await selectRows<{ table_name: string; failures: string; rows: string }>(
    db,
    sql`select table_name, failures::text, rows::text from telemetry_write_failures order by 1`,
  );
  assert.deepEqual(
    failures.map((row) => [row.table_name, Number(row.failures), Number(row.rows)]),
    [
      ["logs", 1, 1],
      ["spans", 1, 2],
    ],
  );

  const window = { from: "2026-11-30", to: "2026-12-03", projectIds: [P], log: () => undefined };
  const repaired = await reconcile(ch.client, db, window);
  assert.deepEqual(repaired.differences.map((d) => [d.table, d.postgres, d.clickhouse]).sort(), [
    ["logs", 1, 0],
    ["spans", 2, 0],
  ]);
  await assertSame(db, { spans: 2, logs: 1, traces: 0, scorers: 0, scores: 0 });
  assert.deepEqual((await reconcile(ch.client, db, window)).differences, []);
});

test("without a ClickHouse URL, no ClickHouse write runs", { skip }, async () => {
  const db = await setup();
  const back = await setClickHouseForWrites(ch.settings, null);
  try {
    await insertOtelSpans(P, [span(1, "t1")], db);
    await createScorer(P, checkDraft({ name: "Fast" }), "u1", db);
  } finally {
    await back();
    await restore();
    restore = await setClickHouseForWrites(ch.settings);
  }
  assert.equal(await chCount("spans"), 0);
  assert.equal(await chCount("scorers"), 0);
  const [failed] = await selectRows<{ n: number }>(
    db,
    sql`select count(*)::int as n from telemetry_write_failures`,
  );
  assert.equal(failed?.n, 0);
});

/** The rows each ingest way stored in Postgres are in ClickHouse, by key. */
async function assertStored({ db }: Deployment): Promise<void> {
  for (const [source, table] of [
    ["otel_spans", "spans"],
    ["otel_logs", "logs"],
    ["events", "model_calls"],
  ] as const) {
    const pg = (
      await selectRows<{ id: string }>(db, sql.raw(`select id::text as id from ${source}`))
    )
      .map((row) => row.id)
      .sort();
    const inCh = (await chRows(`SELECT id FROM ${table} FINAL`))
      .map((row) => String(row.id))
      .sort();
    assert.ok(pg.length > 0, `${source}: the way stored rows`);
    assert.deepEqual(inCh, pg, `${table}: ClickHouse holds the rows of ${source}`);
  }
}

async function chCount(table: string): Promise<number> {
  const [row] = await chRows(`SELECT count() AS n FROM ${table} FINAL`);
  return Number(row?.n ?? 0);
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
  await truncate();
  return drizzle(client, { schema }) as unknown as Db;
}

/** Each test starts from an empty ClickHouse database. */
async function truncate(): Promise<void> {
  for (const table of [...Object.keys(COMPARED), "model_calls", "tool_calls", "trace_tasks"]) {
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  }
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
