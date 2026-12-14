import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { insertOtelLogs, insertOtelSpans } from "@/lib/ingest/otlp/queries";
import "@/lib/ingest/otlp/clickhouse-write";
import "@/lib/ingest/trace-events/clickhouse-write";
import { parseTraceEvents } from "@/lib/ingest/trace-events/parse";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import "@/lib/ledger/turns/clickhouse-write";
import { clickHouseOperations } from "@/lib/mcp/operations/monitoring/clickhouse";
import type { OperationContext } from "@/lib/mcp/registry";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import "@/lib/synthesis/traces/clickhouse-write";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import "@/lib/views/scorers/clickhouse-write";
import { createScorer, insertTraceScores } from "@/lib/views/scorers/store";
import { checkDraft } from "@/lib/views/scorers/test-support";
import { backfillDay, copiedTables } from "./backfill";
import { COPY_BACK_TABLES, type CopyBackState, copyBackState, runCopyBacks } from "./copy-back";
import { reconcile } from "./reconcile";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "./test-support";
import { selectRows } from "./write";

/**
 * The way back (decision only-failure-rules, rule 4): the Postgres rows of the six tables of a
 * project and day range are deleted, as after days with ClickHouse as the only store; the copy back
 * fills them from ClickHouse with the same values, the reconcile then finds no difference, and a
 * second run changes nothing. On the ClickHouse of `TEST_CLICKHOUSE_URL`; without it, nothing runs.
 */

const skip = CLICKHOUSE_SKIP;
const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";
const DAYS = ["2026-12-01", "2026-12-02", "2026-12-03"];
/** "Now" of the copy: after the fixture's days, so every row is settled for the reconcile. */
const NOW = Date.UTC(2026, 11, 4, 12);
type Db = ReturnType<typeof getDb>;

let ch: TestClickHouse;
let restore: () => Promise<void>;
let db: Db;

before(async () => {
  if (skip) return;
  ch = await createTestClickHouse();
  // The seed is written with no ClickHouse URL: only the backfill brings it to ClickHouse.
  restore = await setClickHouseForWrites(ch.settings, null);
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${P}', '${ORG}', 'Agent', 'agent');
  `);
  db = drizzle(client, { schema }) as unknown as Db;
  await seed();
  for (const day of DAYS) {
    for (const table of copiedTables()) await backfillDay(ch.client, db, table, P, day);
  }
  // The copy and the operation read the shared client of this server.
  await restore();
  restore = await setClickHouseForWrites(ch.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
});

/** Every Postgres row of the six tables of the project, as JSON, in a fixed order. */
async function snapshot(): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const table of COPY_BACK_TABLES) {
    const rows = await selectRows<{ j: string }>(
      db,
      sql.raw(`select row_to_json(t)::text as j from ${table.pgTable} t
        where project_id = '${P}' order by ${table.primaryKey.join(", ")}`),
    );
    out[table.table] = rows.map((row) => row.j);
  }
  return out;
}

async function deleteRange(): Promise<void> {
  // The hits go with their events (foreign key); the scores, the summaries, logs and spans by day.
  await db.execute(sql`delete from trace_events where project_id = ${P}::uuid
    and coalesce(occurred_at, received_at) >= '2026-12-01' and coalesce(occurred_at, received_at) < '2026-12-04'`);
  await db.execute(sql`delete from trace_scores where project_id = ${P}::uuid
    and trace_started_at >= '2026-12-01' and trace_started_at < '2026-12-04'`);
  await db.execute(sql`delete from otel_trace_summaries where project_id = ${P}::uuid
    and started_at >= '2026-12-01' and started_at < '2026-12-04'`);
  await db.execute(sql`delete from otel_logs where project_id = ${P}::uuid
    and occurred_at >= '2026-12-01' and occurred_at < '2026-12-04'`);
  await db.execute(sql`delete from otel_spans where project_id = ${P}::uuid
    and started_at >= '2026-12-01' and started_at < '2026-12-04'`);
}

const operations = () => new Map(clickHouseOperations({ db: () => db }).map((o) => [o.id, o]));
const ctx = { projectId: P } as unknown as OperationContext;

async function copyBack(): Promise<CopyBackState> {
  const start = operations().get("copy_back_project_telemetry");
  assert.ok(start);
  const started = await start.execute(ctx, {
    projectId: P,
    fromDay: DAYS[0],
    toDay: DAYS[DAYS.length - 1],
  } as never);
  assert.equal((started.data as CopyBackState).nextDay, "2026-12-03");
  await runCopyBacks(ch.client, db, { projectId: P, now: () => NOW });
  const state = await copyBackState(db, P);
  assert.ok(state);
  return state;
}

test("after the Postgres rows of a range are deleted, the copy back fills them from ClickHouse", {
  skip,
}, async () => {
  const before = await snapshot();
  for (const table of COPY_BACK_TABLES) {
    assert.ok((before[table.table] ?? []).length > 0, `${table.table}: the fixture has rows`);
  }
  await deleteRange();
  for (const rows of Object.values(await snapshot())) assert.deepEqual(rows, []);

  const state = await copyBack();
  assert.deepEqual([state.nextDay, state.daysDone, state.daysTotal], [null, 3, 3]);
  assert.ok(state.finishedAt);
  for (const table of COPY_BACK_TABLES) {
    const rows = (before[table.table] ?? []).length;
    assert.deepEqual(state.counts[table.table], { read: rows, written: rows }, table.table);
  }
  // The same rows, column for column.
  assert.deepEqual(await snapshot(), before);

  // The reconcile of the range finds the stores equal, for each table it checks.
  const reconciled = await reconcile(ch.client, db, {
    from: DAYS[0] as string,
    to: "2026-12-04",
    projectIds: [P],
    now: () => NOW,
    log: () => undefined,
  });
  assert.deepEqual(reconciled.differences, []);

  // The sync status reports the copy and its counts.
  const read = operations().get("get_clickhouse_sync_status");
  assert.ok(read);
  const status = await read.execute(ctx, { projectId: P } as never);
  const copy = (status.data as { copyBack: CopyBackState }).copyBack;
  assert.equal(copy.finishedAt, state.finishedAt);
  assert.deepEqual(copy.counts, state.counts);
});

test("a second run changes nothing", { skip }, async () => {
  const before = await snapshot();
  const state = await copyBack();
  assert.equal(state.nextDay, null);
  for (const table of COPY_BACK_TABLES) {
    const rows = (before[table.table] ?? []).length;
    assert.deepEqual(state.counts[table.table], { read: rows, written: 0 }, table.table);
  }
  assert.deepEqual(await snapshot(), before);
});

test("a range is checked: a day is YYYY-MM-DD, the first not after the last", {
  skip,
}, async () => {
  const start = operations().get("copy_back_project_telemetry");
  for (const [fromDay, toDay] of [
    ["2026-12-03", "2026-12-01"],
    ["2026-02-30", "2026-03-01"],
    ["2024-01-01", "2026-01-01"],
  ]) {
    await assert.rejects(
      start?.execute(ctx, { projectId: P, fromDay, toDay } as never) ?? Promise.resolve(),
      { code: "invalid_params" },
      `${fromDay}..${toDay}`,
    );
  }
});

/** Three days of rows of the six tables, through the write paths. */
async function seed(): Promise<void> {
  const span = (n: number, trace: string, start: string, more: Record<string, unknown> = {}) => {
    const startedAt = new Date(start);
    return {
      id: uuid(n),
      projectId: P,
      receivedAt: startedAt,
      traceId: trace,
      spanId: n.toString(16).padStart(16, "0"),
      parentSpanId: null,
      name: "agent.run",
      kind: 1,
      spanClass: "other",
      startedAt,
      endedAt: new Date(startedAt.getTime() + 100),
      durationMs: 100,
      statusCode: 1,
      attributes: { "gen_ai.request.model": "m", "app.count": 3, "app.flag": true },
      properties: { plan: "pro" },
      ...more,
    };
  };
  await insertOtelSpans(
    P,
    [
      span(1, "t1", "2026-12-01T10:00:00Z", {
        model: "m-a",
        inputTokens: 5,
        spanClass: "llm_call",
        costUsd: "0.012345",
      }),
      span(2, "t1", "2026-12-01T10:00:01.123456Z"),
      span(3, "t2", "2026-12-02T10:00:00Z", { events: [{ name: "e", attributes: { a: 1 } }] }),
      span(4, "t3", "2026-12-03T10:00:00Z"),
    ] as never,
    db,
  );
  await insertOtelLogs(
    P,
    [1, 2].map((n) => ({
      id: uuid(100 + n),
      projectId: P,
      receivedAt: new Date(Date.UTC(2026, 11, n, 11)),
      occurredAt: new Date(Date.UTC(2026, 11, n, 11)),
      eventName: "experiment.selected",
      traceId: `t${n}`,
      body: { text: "hello", n },
      attributes: { k: "v", n },
    })),
    db,
  );
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  const scorer = await createScorer(P, checkDraft({ name: "Fast" }), "u1", db);
  await insertTraceScores(
    ["t1", "t2"].map((traceId, n) => ({
      scorerId: scorer,
      projectId: P,
      traceId,
      value: 0.75,
      passed: true,
      confidence: null,
      traceStartedAt: new Date(Date.UTC(2026, 11, n + 1, 10)),
    })),
    db,
  );
  const { valid } = parseTraceEvents([
    {
      v: 2,
      ts: Date.UTC(2026, 11, 3, 9),
      session_id: "s",
      source_id: "w",
      event_id: "e1",
      type: "invoke_end",
      tool_id: "search",
      trace_id: "t3",
    },
    {
      v: 2,
      ts: Date.UTC(2026, 11, 2, 9, 30),
      session_id: "s",
      source_id: "w",
      event_id: "e2",
      type: "search",
      query: "find",
      hits: [{ tool_id: "search", score: 0.8 }, { tool_id: "fetch" }],
      trace_id: "t2",
    },
  ]);
  await insertTraceEvents(
    P,
    valid.map((event) => ({ ...event, ingestSource: "runtime" as const })),
    db as never,
  );
  // The fixture's own clock: received when it happened, long settled for the reconcile.
  await db.execute(
    sql`update trace_events set received_at = occurred_at where project_id = ${P}::uuid`,
  );
}

function uuid(value: number): string {
  return `00000000-0000-8000-8000-${value.toString(16).padStart(12, "0")}`;
}
