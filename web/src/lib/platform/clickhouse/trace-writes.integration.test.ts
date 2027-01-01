import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { modelCallsReader, spansReader } from "@/lib/ingest/otlp/clickhouse-write";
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
  usageOf,
} from "@/lib/ingest/queue/test-support";
import { consolidateTraceEvents } from "@/lib/ingest/trace-events/consolidate";
import type { ParsedTraceEvent } from "@/lib/ingest/trace-events/parse";
import "@/lib/ingest/trace-events/clickhouse-write";
import { spanRetentionDays } from "@/lib/jobs/retention";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { createScorer, insertTraceScores } from "@/lib/views/scorers/store";
import { checkDraft } from "@/lib/views/scorers/test-support";
import { buildQueuedAgentRuns, markedTraceDays, type RollupCursor } from "./agent-run-rollup";
import { ClickHouseOnlyWriteError } from "./only";
import { telemetryProjectDeletes } from "./schema";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "./test-support";
import { deleteExpired, deleteRemovedProjects } from "./upkeep";
import { selectRows, type TableReader, writeClickHouse } from "./write";

/**
 * The writes of the trace data, which ClickHouse alone stores (ADR-0025): each write site stores
 * its rows in ClickHouse with the counts `on conflict do nothing` gave; a failed write fails the
 * batch, which the queue tries again; a read-back of Postgres rows throws; the retention, the
 * delete of a removed project and the agent run rollup run. Against `TEST_CLICKHOUSE_URL`;
 * without it, nothing runs here.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";
const DAY_MS = 86_400_000;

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

// --- the write sites -----------------------------------------------------------------------------

test("spans, logs and scores reach ClickHouse with the counts of `on conflict do nothing`", {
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

  const counts = await (async () => ({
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
  }))();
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
  const rewrite = await insertOtelSpans(
    P,
    [span(1, "t1", { model: "gpt-5.5" }), span(5, "t3")],
    db,
    { onConflict: "update" },
  );
  assert.deepEqual(rewrite, { accepted: 1, updated: 1 });
  assert.deepEqual(
    await chValues(`SELECT ifNull(model, '') AS v FROM spans FINAL WHERE span_id = '${spanId(1)}'`),
    ["gpt-5.5"],
  );
});

test("a rewritten span whose start moved leaves one live row", { skip }, async () => {
  const db = await setup();
  await insertOtelSpans(P, [span(1, "t1")], db);
  const moved = span(1, "t1", { startedAt: new Date(Date.UTC(2026, 11, 2, 9)) });
  await insertOtelSpans(P, [moved], db, { onConflict: "update" });
  assert.deepEqual(await chValues("SELECT toString(toDate(started_at)) AS v FROM spans FINAL"), [
    "2026-12-02",
  ]);
});

test("an experiment log merges into the stored one in ClickHouse", { skip }, async () => {
  const db = await setup();
  const first = experimentEvent("e1", { arm: "a", role: "control" }, "t1");
  const second = experimentEvent("e1", { arm: "b" }, null);
  await consolidateTraceEvents(P, [first], db, { appendOnly: false });
  const { accepted } = await consolidateTraceEvents(
    P,
    [{ ...second, clientEventId: "e1-again" }],
    db,
  );
  assert.equal(accepted, 1);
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
  test(`an OTLP ingest stores its spans and logs in ClickHouse and counts the usage: ${way}`, {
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
        const queue = testQueue();
        await ingestTraces(deployment, sent.traces, queue);
        await ingestLogs(deployment, sent.logs, queue);
        await drain(queue, envelopeHandler(deployment), 2);
      }
      assert.ok((await usageOf(deployment)) > 0, "the usage is counted");
      // The model calls stay in Postgres, with their copy in ClickHouse (decision events-move).
      await assertPostgresHas(deployment, "events");
      assert.ok((await chCount("spans")) > 0, "spans in ClickHouse");
      assert.ok((await chCount("logs")) > 0, "logs in ClickHouse");
    } finally {
      await deployment.client.close();
    }
  });
}

test("with ClickHouse stopped, the batch fails, the queue tries it again, and it is stored once", {
  skip,
}, async () => {
  await truncate();
  const deployment = await setupDeployment();
  const stopped = "http://127.0.0.1:9";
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
    assert.equal(await chCount("spans"), 1, "the batch is stored once");
    assert.equal(await chCount("spans", false), 1);
  } finally {
    await restore();
    restore = await setClickHouseForWrites(ch.settings);
    await deployment.client.close();
  }
});

test("a read-back of Postgres rows of the trace data throws", { skip }, async () => {
  const db = await setup();
  await assert.rejects(
    // The types refuse it (an OnlyWriter is not a TableReader); this checks the guard at run time.
    writeClickHouse(db, spansReader as unknown as TableReader, [
      { projectId: P, key: span(1, "t1").id },
    ]),
    /otel_spans has no Postgres rows/,
  );
});

// --- the jobs -------------------------------------------------------------------------------------

test("the retention delete and the delete of a removed project run", { skip }, async () => {
  const db = await setup();
  const now = Date.now();
  const daysAgo = (days: number) => new Date(now - days * DAY_MS);
  const keptDays = spanRetentionDays();
  const startedAt = daysAgo(keptDays + 1);
  await insertOtelSpans(
    P,
    [
      span(1, "t1", { receivedAt: daysAgo(keptDays + 1), startedAt }),
      span(2, "t2", { receivedAt: daysAgo(keptDays - 1), startedAt }),
    ],
    db,
  );
  const traces = () => chValues("SELECT trace_id AS v FROM spans FINAL");

  await db.insert(schema.orgHolds).values({ projectId: P });
  await deleteExpired(ch.client, db);
  assert.deepEqual(await traces(), ["t1", "t2"], "a project on hold keeps its spans");

  await db.delete(schema.orgHolds);
  await deleteExpired(ch.client, db);
  assert.deepEqual(await traces(), ["t2"], "only the span received before the limit goes");

  await db.insert(telemetryProjectDeletes).values({ projectId: P });
  assert.equal(await deleteRemovedProjects(ch.client, db), 1);
  assert.equal(await chCount("spans"), 0);
});

test("agent spans leave a mark for their trace and day, and the rollup builds their runs", {
  skip,
}, async () => {
  const db = await setup();
  for (const table of ["agent_run_rollup", "agent_run_marks", "agent_run_rollup_queue"]) {
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  }
  await insertOtelSpans(
    P,
    [
      span(1, "t1", { agentKey: "planner", operationName: "invoke_agent" }),
      span(2, "t1", { agentKey: "planner", costUsd: "0.25", statusCode: 2 }),
      span(3, "t1", { agentKey: "writer", callerAgentKey: "planner" }),
    ],
    db,
  );
  assert.deepEqual(
    await chValues(
      "SELECT DISTINCT concat(toString(day), ' ', trace_id) AS v FROM agent_run_marks",
    ),
    ["2026-12-01 t1"],
    "the write marks its trace-day",
  );
  await buildQueuedAgentRuns(ch.client, memoryCursor(), { lagMs: 0 });
  const runs = await chRowsOf(
    "SELECT toString(day) AS day, trace_id, runs FROM agent_run_rollup FINAL ORDER BY day, trace_id",
  );
  assert.ok(runs.length > 0, "the build holds runs");

  const toBuild = () =>
    chValues(
      `SELECT concat(toString(day), ' ', trace_id) AS v FROM (${markedTraceDays(`project_id = '${P}'`)})`,
    );
  assert.deepEqual(await toBuild(), [], "the build stands for the mark");
  await deleteExpired(ch.client, db, Date.now() + spanRetentionDays() * DAY_MS);
  assert.deepEqual(await toBuild(), ["2026-12-01 t1"], "the retention marks the trace-day again");
});

// --- helpers -----------------------------------------------------------------------------------------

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

function uuid(value: number): string {
  return `00000000-0000-8000-8000-${value.toString(16).padStart(12, "0")}`;
}

function spanId(value: number): string {
  return value.toString(16).padStart(16, "0");
}

// The model calls keep their reader (the dual write): imported so its table is registered.
void modelCallsReader;
