import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { resetConfigForTests } from "@/config";
import {
  buildLogRow,
  buildSpanRow,
  logsReader,
  modelCallsReader,
  spansReader,
} from "@/lib/ingest/otlp/clickhouse-write";
import {
  insertEventsWithMetrics,
  insertOtelLogs,
  insertOtelSpans,
} from "@/lib/ingest/otlp/queries";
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
  usageOf,
} from "@/lib/ingest/queue/test-support";
import { consolidateTraceEvents } from "@/lib/ingest/trace-events/consolidate";
import type { ParsedTraceEvent } from "@/lib/ingest/trace-events/parse";
import "@/lib/ingest/trace-events/clickhouse-write";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { buildTraceRow, tracesReader } from "@/lib/synthesis/traces/clickhouse-write";
import { otelTraceSummaries } from "@/lib/synthesis/traces/schema";
import {
  recomputeTraceSummaries,
  refreshTraceSummaries,
} from "@/lib/synthesis/traces/summary-refresh";
import { buildScoreRow, scoresReader } from "@/lib/views/scorers/clickhouse-write";
import { createScorer, insertTraceScores } from "@/lib/views/scorers/store";
import { checkDraft } from "@/lib/views/scorers/test-support";
import { buildQueuedAgentRuns, type RollupCursor } from "./agent-run-rollup";
import { runBackfills, startBackfill } from "./backfill";
import { ClickHouseOnlyWriteError } from "./only";
import { deleteExpired, deleteRemovedProjects, reconcile } from "./reconcile";
import { telemetryProjectDeletes } from "./schema";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "./test-support";
import {
  type CopyRow,
  insertClickHouseRows,
  selectRows,
  type TableReader,
  writeClickHouse,
} from "./write";

/**
 * RTL-2249, `telemetry.clickhouse.only` (CLICKHOUSE_ONLY=1): ClickHouse is the only store of
 * `otel_spans`, `otel_logs`, `otel_trace_summaries` and `trace_scores`. Each builder makes the row
 * the read-back of the dual write makes; each write site leaves Postgres empty and ClickHouse full,
 * with the counts of Postgres; a failed write fails the batch, which the queue tries again; the
 * copy jobs of the four tables stop and the rest keep running. Against `TEST_CLICKHOUSE_URL`;
 * without it, nothing runs here.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";
const ONLY_SOURCES = ["otel_spans", "otel_logs", "otel_trace_summaries", "trace_scores"] as const;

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

/** Turns the setting on or off for the code under test (the config is read again). */
function setOnly(on: boolean): void {
  if (on) process.env.CLICKHOUSE_ONLY = "1";
  else delete process.env.CLICKHOUSE_ONLY;
  resetConfigForTests();
}

async function withOnly<T>(work: () => Promise<T>): Promise<T> {
  setOnly(true);
  try {
    return await work();
  } finally {
    setOnly(false);
  }
}

// --- the builders --------------------------------------------------------------------------------

test("each builder makes the ClickHouse row the read-back of the stored Postgres row makes", {
  skip,
}, async () => {
  const db = await setup();
  const version = 1_000_000;
  const at = new Date(Date.UTC(2026, 11, 1, 10, 5, 0, 250));

  const spans = [
    span(1, "t1", {
      costUsd: "0.0025",
      model: "gpt-5.5",
      inputTokens: 12,
      ttftMs: 31.5,
      attributes: { "gen_ai.request.temperature": 0.2, b: { nested: [1, "x"] }, "app.name": "é" },
      experimentAttrs: { arm: "b", n: 2 },
      events: [{ name: "retry", time: "2026-12-01T10:00:00.5Z", attributes: { n: 1 } }] as never,
      links: [{ traceId: "t0", spanId: "s0" }] as never,
      properties: { plan: "pro", region: "eu" },
      sessionId: "s-1",
      sessionKeyRank: 0,
      endUserId: "u-1",
      mcpClient: "claude-code",
      agentKey: "planner",
      parentSpanId: "p",
    }),
    span(2, "t1", {}),
  ];
  await insertOtelSpans(P, spans, db);
  const logs = [
    log(1, "t1", { body: { text: "hi", parts: [1, 2] }, experimentAttrs: { x: true } }),
    log(2, null, {}),
  ];
  await insertOtelLogs(P, logs, db);

  const summary = {
    projectId: P,
    traceId: "t1",
    startedAt: at,
    durationMs: 1234.5,
    hasError: true,
    rootError: false,
    runFailed: null,
    inputTokens: 40,
    outputTokens: 7,
    costUsd: "0.0123456",
    toolCalls: 2,
    llmCalls: 1,
    firstInputTokens: 40,
    idleMs: 12.25,
    maxGapMs: 10,
    finishReason: "stop",
    ttftMs: null,
    models: ["gpt-5.5"],
    tools: ["get_weather", "search"],
    agents: ["planner"],
    mcpServers: [],
    serviceName: "svc",
    environment: null,
    geoCountry: "IT",
    geoRegion: null,
    sessionId: "s-1",
    endUserId: null,
    properties: { plan: "pro" },
    spansMaxReceivedAt: at,
    updatedAt: at,
  };
  await db.insert(otelTraceSummaries).values(summary);

  const scorerId = await createScorer(P, checkDraft({ name: "Fast" }), "u1", db);
  const scores = [
    {
      scorerId,
      projectId: P,
      traceId: "t1",
      value: 1,
      passed: true,
      confidence: 0.75,
      traceStartedAt: at,
      scoredAt: at,
    },
    {
      scorerId,
      projectId: P,
      traceId: "t2",
      value: 3,
      passed: null,
      confidence: null,
      traceStartedAt: at,
      scoredAt: at,
    },
  ];
  await insertTraceScores(scores, db);

  await assertParity(
    db,
    spansReader,
    spans.map((row) => row.id),
    (v) => spans.map((row) => buildSpanRow({ ...row, projectId: P }, v, new Date())),
    version,
  );
  await assertParity(
    db,
    logsReader,
    logs.map((row) => row.id),
    (v) => logs.map((row) => buildLogRow({ ...row, projectId: P }, v, new Date())),
    version,
  );
  await assertParity(
    db,
    tracesReader,
    ["t1"],
    (v) => [buildTraceRow(summary, v, new Date())],
    version,
  );
  await assertParity(
    db,
    scoresReader,
    scores.map((row) => `${row.scorerId}:${row.traceId}`),
    (v) => scores.map((row) => buildScoreRow(row, v, new Date())),
    version,
  );
});

// --- the write sites -----------------------------------------------------------------------------

test("with the setting on, spans, logs, experiment logs and scores reach ClickHouse alone, with Postgres's counts", {
  skip,
}, async () => {
  const db = await setup();
  const scorerId = await createScorer(P, checkDraft({ name: "Fast" }), "u1", db);
  const at = new Date(Date.UTC(2026, 11, 1, 10));
  const score = (traceId: string, value: number) => ({
    scorerId,
    projectId: P,
    traceId,
    value,
    passed: value === 1,
    confidence: null,
    traceStartedAt: at,
  });

  const counts = await withOnly(async () => ({
    spans: await insertOtelSpans(P, [span(1, "t1"), span(2, "t1"), span(3, "t2")], db, {
      countByTrace: true,
    }),
    // The same spans sent again: nothing new, as `on conflict do nothing` counts it.
    again: await insertOtelSpans(P, [span(1, "t1"), span(2, "t1"), span(4, "t2")], db, {
      countByTrace: true,
    }),
    logs: await insertOtelLogs(P, [log(1, "t1", {}), log(2, null, {})], db),
    logsAgain: await insertOtelLogs(P, [log(1, "t1", {}), log(3, "t1", {})], db),
    scores: await insertTraceScores([score("t1", 1), score("t2", 0)], db),
    scoresAgain: await insertTraceScores([score("t1", 0), score("t3", 1)], db),
  }));
  assert.deepEqual(counts.spans, {
    accepted: 3,
    acceptedByTrace: new Map([
      ["t1", 2],
      ["t2", 1],
    ]),
  });
  assert.deepEqual(counts.again, { accepted: 1, acceptedByTrace: new Map([["t2", 1]]) });
  assert.deepEqual(counts.logs, { accepted: 2 });
  assert.deepEqual(counts.logsAgain, { accepted: 1 });
  assert.equal(counts.scores, 2);
  assert.equal(counts.scoresAgain, 1);

  await assertPostgresEmpty(db);
  // Each row once, live: the same span sent twice is stored once.
  assert.deepEqual(await chCounts(), { spans: 4, logs: 3, scores: 3 });
  assert.equal(
    await chCount("spans", false),
    4,
    "the second send wrote no row of the stored spans",
  );
  // A scored trace keeps its first score.
  assert.deepEqual(
    await chValues(`SELECT toString(value) AS v FROM scores FINAL WHERE trace_id = 't1'`),
    ["1"],
  );

  // An import rewrites: one stored span is counted as updated, a new one as accepted.
  const rewrite = await withOnly(() =>
    insertOtelSpans(P, [span(1, "t1", { model: "gpt-5.5" }), span(5, "t3")], db, {
      onConflict: "update",
    }),
  );
  assert.deepEqual(rewrite, { accepted: 1, updated: 1 });
  assert.deepEqual(
    await chValues(`SELECT ifNull(model, '') AS v FROM spans FINAL WHERE span_id = '${spanId(1)}'`),
    ["gpt-5.5"],
  );
  await assertPostgresEmpty(db);
});

test("with the setting on, a rewritten span whose start moved leaves one live row", {
  skip,
}, async () => {
  const db = await setup();
  await withOnly(async () => {
    await insertOtelSpans(P, [span(1, "t1")], db);
    const moved = span(1, "t1", { startedAt: new Date(Date.UTC(2026, 11, 2, 9)) });
    await insertOtelSpans(P, [moved], db, { onConflict: "update" });
  });
  assert.deepEqual(await chValues("SELECT toString(toDate(started_at)) AS v FROM spans FINAL"), [
    "2026-12-02",
  ]);
});

test("with the setting on, an experiment log merges into the stored one in ClickHouse", {
  skip,
}, async () => {
  const db = await setup();
  const first = experimentEvent("e1", { arm: "a", role: "control" }, "t1");
  const second = experimentEvent("e1", { arm: "b" }, null);
  const { accepted } = await withOnly(async () => {
    await consolidateTraceEvents(P, [first], db, { appendOnly: false });
    return consolidateTraceEvents(P, [{ ...second, clientEventId: "e1-again" }], db);
  });
  assert.equal(accepted, 1);
  await assertPostgresEmpty(db);
  const [row] = await chRowsOf(
    `SELECT trace_id, experiment_arm, experiment_role, ingest_source FROM logs FINAL`,
  );
  // The runtime's new arm wins; the role and the trace it lacks keep the stored ones.
  assert.deepEqual(row, {
    trace_id: "t1",
    experiment_arm: "b",
    experiment_role: "control",
    ingest_source: "runtime",
  });
});

for (const way of ["direct", "postgres queue", "kafka"] as const) {
  test(`with the setting on, an OTLP ingest leaves no row of the four tables in Postgres: ${way}`, {
    skip,
  }, async () => {
    const usage: number[] = [];
    for (const only of [false, true]) {
      await truncate();
      const deployment = await setupDeployment();
      setOnly(only);
      try {
        const sent = { traces: [modelCallBody()], logs: [logsBody()], events: [] };
        if (way === "direct") {
          await ingestTraces(deployment, sent.traces);
          await ingestLogs(deployment, sent.logs);
        } else if (way === "postgres queue") {
          await ingestThroughLane(deployment, sent);
          await drainLane(deployment);
        } else {
          const queue = testQueue();
          await ingestTraces(deployment, sent.traces, queue);
          await ingestLogs(deployment, sent.logs, queue);
          await drain(queue, envelopeHandler(deployment), 2);
        }
        usage.push(await usageOf(deployment));
        if (only) {
          await assertPostgresEmpty(deployment.db);
          // The model calls keep the dual write (decision only-scope).
          await assertPostgresHas(deployment, "events");
        }
        assert.ok((await chCount("spans")) > 0, "spans in ClickHouse");
        assert.ok((await chCount("logs")) > 0, "logs in ClickHouse");
      } finally {
        setOnly(false);
        await deployment.client.close();
      }
    }
    assert.equal(usage[1], usage[0], "the usage count is the same with the setting on and off");
  });
}

test("with the setting on and ClickHouse stopped, the batch fails, the queue tries it again, and it is stored once", {
  skip,
}, async () => {
  await truncate();
  const deployment = await setupDeployment();
  const stopped = "http://127.0.0.1:9";
  setOnly(true);
  try {
    // Directly: the write throws, and the failure is counted.
    const back = await setClickHouseForWrites(ch.settings, stopped);
    try {
      await assert.rejects(
        insertOtelSpans(P, [span(1, "t1")], deployment.db),
        (error) => error instanceof ClickHouseOnlyWriteError,
      );
    } finally {
      await back();
    }
    // Through the queue: the first delivery finds ClickHouse stopped, the next one stores.
    const queue = testQueue();
    await ingestTraces(deployment, [modelCallBody()], queue);
    const handler = envelopeHandler(deployment);
    let deliveries = 0;
    const settled = await drain(
      queue,
      async (message, delivery) => {
        deliveries += 1;
        const down = deliveries === 1;
        const undo = await setClickHouseForWrites(ch.settings, down ? stopped : ch.settings.url);
        try {
          return await handler(message, delivery);
        } finally {
          if (down) await undo();
        }
      },
      2,
    );
    assert.equal(settled[0]?.outcome === "ack", false, "the first delivery is not acknowledged");
    assert.equal(settled.at(-1)?.outcome, "ack");
    await assertPostgresEmpty(deployment.db);
    assert.equal(await chCount("spans"), 1, "the batch is stored once");
    assert.equal(await chCount("spans", false), 1);
  } finally {
    setOnly(false);
    await restore();
    restore = await setClickHouseForWrites(ch.settings);
    await deployment.client.close();
  }
});

test("with the setting off, a stopped ClickHouse fails nothing, as before", { skip }, async () => {
  const db = await setup();
  const back = await setClickHouseForWrites(ch.settings, "http://127.0.0.1:9");
  try {
    assert.deepEqual(await insertOtelSpans(P, [span(1, "t1")], db), { accepted: 1 });
  } finally {
    await back();
  }
  const [stored] = await selectRows<{ n: number }>(
    db,
    sql`select count(*)::int as n from otel_spans`,
  );
  assert.equal(stored?.n, 1);
});

test("with the setting on, a read-back of the four tables throws and the summary sweep of Postgres stops", {
  skip,
}, async () => {
  const db = await setup();
  await withOnly(async () => {
    await assert.rejects(
      writeClickHouse(db, spansReader, [{ projectId: P, key: span(1, "t1").id }]),
      /CLICKHOUSE_ONLY: otel_spans has no Postgres rows/,
    );
    await assert.rejects(
      recomputeTraceSummaries(db, [{ projectId: P, traceId: "t1" }]),
      /CLICKHOUSE_ONLY/,
    );
    const swept = await refreshTraceSummaries({}, db);
    assert.equal(swept.caughtUp, true);
    assert.equal(swept.spansScanned, 0);
  });
});

// --- the jobs -------------------------------------------------------------------------------------

test("with the setting on, the reconcile and the backfill leave the four tables alone and still copy the rest", {
  skip,
}, async () => {
  const db = await setup();
  const recent = Date.now() - 3_600_000;
  // A model call stored while ClickHouse was away: Postgres has it, ClickHouse not.
  const away = await setClickHouseForWrites(ch.settings, null);
  try {
    await insertEventsWithMetrics(P, [modelCall("h1", "t1", recent)], db);
  } finally {
    await away();
  }
  await withOnly(() => insertOtelSpans(P, [span(1, "t1", { startedAt: new Date(recent) })], db));
  assert.equal(await chCount("model_calls"), 0);

  const day = new Date(recent).toISOString().slice(0, 10);
  const window = {
    from: day,
    to: "2999-01-01",
    projectIds: [P],
    log: () => undefined,
    now: () => Date.now() + 600_000,
  };
  const found = await withOnly(() => reconcile(ch.client, db, window));
  assert.deepEqual(
    found.differences.map((d) => d.table),
    ["model_calls"],
    "the reconcile compares only the tables both stores hold",
  );
  assert.equal(await chCount("model_calls"), 1, "the reconcile of model calls still repairs");
  assert.equal(await chCount("spans"), 1, "the span only ClickHouse holds is kept");

  await withOnly(async () => {
    await startBackfill(ch.client, db, P);
    await runBackfills(ch.client, db, { projectId: P });
  });
  assert.equal(await chCount("spans"), 1, "the backfill does not delete it either");
  assert.equal(await chCount("model_calls"), 1);
});

test("with the setting on, the retention delete and the delete of a removed project still run", {
  skip,
}, async () => {
  const db = await setup();
  const old = new Date(Date.now() - 400 * 86_400_000);
  await withOnly(() =>
    insertOtelSpans(
      P,
      [
        span(1, "t1", { receivedAt: old, startedAt: old }),
        span(2, "t2", { startedAt: new Date() }),
      ],
      db,
    ),
  );
  await withOnly(() => deleteExpired(ch.client, db));
  assert.deepEqual(await chValues("SELECT trace_id AS v FROM spans FINAL"), ["t2"]);

  await db.insert(telemetryProjectDeletes).values({ projectId: P });
  assert.equal(await withOnly(() => deleteRemovedProjects(ch.client, db)), 1);
  assert.equal(await chCount("spans"), 0);
});

test("with the setting on, agent spans leave a mark for their trace and day, and the rollup is the same", {
  skip,
}, async () => {
  const builds: unknown[] = [];
  for (const only of [false, true]) {
    const db = await setup();
    for (const table of ["agent_run_rollup", "agent_run_marks", "agent_run_rollup_queue"]) {
      await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
    }
    setOnly(only);
    try {
      await insertOtelSpans(
        P,
        [
          span(1, "t1", { agentKey: "planner", operationName: "invoke_agent" }),
          span(2, "t1", { agentKey: "planner", costUsd: "0.25", statusCode: 2 }),
          span(3, "t1", { agentKey: "writer", callerAgentKey: "planner" }),
        ],
        db,
      );
    } finally {
      setOnly(false);
    }
    assert.deepEqual(
      await chValues(
        "SELECT DISTINCT concat(toString(day), ' ', trace_id) AS v FROM agent_run_marks",
      ),
      ["2026-12-01 t1"],
      "the write marks its trace-day",
    );
    await buildQueuedAgentRuns(ch.client, memoryCursor(), { lagMs: 0 });
    builds.push(
      await chRowsOf(
        "SELECT toString(day) AS day, trace_id, runs FROM agent_run_rollup FINAL ORDER BY day, trace_id",
      ),
    );
  }
  assert.ok((builds[0] as unknown[]).length > 0, "the build holds runs");
  assert.deepEqual(builds[1], builds[0]);
});

// --- helpers -----------------------------------------------------------------------------------------

/**
 * The read-back row and the built row of the same keys give the same ClickHouse rows: each is
 * written to the empty table and read back as ClickHouse holds it.
 */
async function assertParity(
  db: Db,
  reader: TableReader,
  keys: string[],
  build: (version: number) => CopyRow[],
  version: number,
): Promise<void> {
  const readBack = await reader.read(db, P, keys, version);
  const built = build(version);
  assert.equal(readBack.length, keys.length, `${reader.table}: Postgres holds the rows`);
  const byKey = (rows: CopyRow[]) => [...rows].sort((a, b) => a._key.localeCompare(b._key));
  assert.deepEqual(
    byKey(built).map((row) => Object.keys(row).sort()),
    byKey(readBack).map((row) => Object.keys(row).sort()),
    `${reader.table}: the builder gives the columns of the read-back`,
  );
  const stored = async (rows: CopyRow[]) => {
    await ch.client.command({ query: `TRUNCATE TABLE ${reader.table}` });
    await insertClickHouseRows(ch.client, reader.table, rows);
    return chRowsOf(`SELECT * FROM ${reader.table} ORDER BY ${reader.keyExpr}`);
  };
  assert.deepEqual(await stored(built), await stored(readBack), `${reader.table}: same rows`);
  await ch.client.command({ query: `TRUNCATE TABLE ${reader.table}` });
}

async function assertPostgresEmpty(db: Db): Promise<void> {
  for (const source of ONLY_SOURCES) {
    const [row] = await selectRows<{ n: number }>(
      db,
      sql.raw(`select count(*)::int as n from ${source}`),
    );
    assert.equal(row?.n, 0, `${source} has no row`);
  }
}

async function assertPostgresHas({ db }: Deployment, source: string): Promise<void> {
  const [row] = await selectRows<{ n: number }>(
    db,
    sql.raw(`select count(*)::int as n from ${source}`),
  );
  assert.ok((row?.n ?? 0) > 0, `${source} has rows`);
}

/** Live rows (`FINAL`), or every stored row version with `final` false. */
async function chCount(table: string, final = true): Promise<number> {
  const [row] = await chRowsOf(`SELECT count() AS n FROM ${table}${final ? " FINAL" : ""}`);
  return Number(row?.n ?? 0);
}

async function chCounts(): Promise<Record<string, number>> {
  return {
    spans: await chCount("spans"),
    logs: await chCount("logs"),
    scores: await chCount("scores"),
  };
}

async function chValues(query: string): Promise<string[]> {
  return (await chRowsOf(query)).map((row) => String(row.v)).sort();
}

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
  await truncate();
  return drizzle(client, { schema }) as unknown as Db;
}

/** Each test starts from an empty ClickHouse database. */
async function truncate(): Promise<void> {
  for (const table of [
    "spans",
    "logs",
    "traces",
    "scores",
    "scorers",
    "model_calls",
    "tool_calls",
    "trace_tasks",
  ]) {
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  }
}

function memoryCursor(): RollupCursor {
  let at: number | null = null;
  return {
    read: async () => at,
    save: async (next) => {
      at = next;
    },
  };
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

function log(n: number, trace: string | null, overrides: Partial<NewOtelLog>): NewOtelLog {
  return {
    id: uuid(100 + n),
    projectId: P,
    receivedAt: new Date(Date.UTC(2026, 11, 1, 10, 1, n)),
    occurredAt: new Date(Date.UTC(2026, 11, 1, 10, 0, n)),
    eventName: "experiment.selected",
    traceId: trace,
    attributes: { arm: "b", n },
    ...overrides,
  };
}

function experimentEvent(
  eventId: string,
  payload: Record<string, unknown>,
  traceId: string | null,
): ParsedTraceEvent {
  return {
    ingestSource: "runtime",
    clientEventId: eventId,
    eventId,
    sourceId: "worker-a",
    invocationId: null,
    traceId,
    spanId: null,
    turnId: null,
    type: "experiment_selected",
    schemaVersion: 2,
    sessionId: "session-1",
    occurredAt: new Date(Date.UTC(2026, 11, 1, 10)),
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
    payload: { experiment_id: "exp-1", ...payload },
    hits: [],
  };
}

function modelCall(hash: string, traceId: string, at: number) {
  const time = new Date(at);
  return {
    event: {
      projectId: P,
      occurredAt: time,
      provider: "openai",
      model: "gpt-4o",
      inputTokens: 10,
      outputTokens: 0,
      costUsd: "0.012000",
      dedupeHash: hash,
      traceId,
      spanId: `${traceId}-s`,
    },
    metric: {
      eventTime: time,
      tokensByCategory: {
        skills: 0,
        tools: 0,
        history: 0,
        memory: 0,
        user_input: 0,
        unattributed: 0,
      },
      splits: { history_cached: 0, history_uncached: 0, tools_used: 0, tools_unused: 0 },
      toolsTotalCount: 0,
      toolsUsedCount: 0,
      inputTokens: 10,
      outputTokens: 0,
      costUsd: "0.012000",
      categorizerVersion: 1,
    },
  };
}

function uuid(value: number): string {
  return `00000000-0000-8000-8000-${value.toString(16).padStart(12, "0")}`;
}

function spanId(value: number): string {
  return value.toString(16).padStart(16, "0");
}

// The model calls keep their reader (the dual write): imported so its table is registered.
void modelCallsReader;
