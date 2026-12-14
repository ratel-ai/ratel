import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { resetConfigForTests } from "@/config";
import type { DecisionMapping } from "@/lib/ingest/attribute-mappings/decision";
import { previewDecisionMapping } from "@/lib/ingest/attribute-mappings/decision-preview";
import { previewSessionKeys } from "@/lib/ingest/attribute-mappings/preview";
import { processLogs } from "@/lib/ingest/otlp/process-logs";
import { processTraces } from "@/lib/ingest/otlp/process-traces";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import type { Envelope } from "@/lib/ingest/queue/envelope";
import type { EnvelopeHandler } from "@/lib/ingest/queue/port/envelope-queue";
import { createEnvelopeHandler } from "@/lib/ingest/queue/process";
import {
  type Deployment,
  dumpTables,
  envelopeHandler,
  ingestLogs,
  ingestTraces,
  logsBody,
  modelCallBody,
  processEventsDeps,
  processLogsDeps,
  processTracesDeps,
  setupDeployment,
  usageOf,
} from "@/lib/ingest/queue/test-support";
import { processEvents } from "@/lib/ingest/trace-events/process-events";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "./test-support";

/**
 * RTL-2250, the reads of the ingest with `telemetry.clickhouse.only`: Postgres holds no span, log,
 * summary or score, so each read of a stored row goes to ClickHouse and gives what Postgres gave.
 * Against `TEST_CLICKHOUSE_URL`; without it, nothing runs here.
 */

const P = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const ONLY_TABLES = [
  "otel_spans",
  "otel_logs",
  "otel_trace_summaries",
  "trace_scores",
  "trace_events",
  "trace_event_hits",
];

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

async function truncate(): Promise<void> {
  for (const table of [
    "spans",
    "logs",
    "traces",
    "scores",
    "model_calls",
    "tool_calls",
    "trace_events",
    "trace_event_hits",
  ])
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
}

/** What the run stored: Postgres less the only tables and the jobs, and ClickHouse's rows of them. */
async function stored(deployment: Deployment) {
  const { jobs: _jobs, ...tables } = await dumpTables(deployment);
  for (const name of ONLY_TABLES) delete tables[name];
  return {
    ...tables,
    spans: await chRows(
      "SELECT * EXCEPT (id, version, received_at) FROM spans FINAL WHERE is_deleted = 0",
    ),
    logs: await chRows(
      `SELECT * EXCEPT (id, version, received_at, occurred_at),
        if(event_name = 'ratel.note', NULL, occurred_at) AS occurred -- a note with no time takes the time of ingest
      FROM logs FINAL WHERE is_deleted = 0`,
    ),
    // RTL-2269: the trace events the OTLP bridge makes are in ClickHouse alone with the setting on.
    trace_events: await chRows(
      "SELECT * EXCEPT (version, received_at) FROM trace_events FINAL WHERE is_deleted = 0",
    ),
    trace_event_hits: await chRows(
      "SELECT * EXCEPT (id, version, received_at) FROM trace_event_hits FINAL WHERE is_deleted = 0",
    ),
  };
}

async function chRows(query: string): Promise<string[]> {
  const result = await ch.client.query({ query, format: "JSONEachRow" });
  return ((await result.json()) as Record<string, unknown>[])
    .map((row) => JSON.stringify(row))
    .sort();
}

for (const order of ["spans, then logs", "logs, then spans"] as const) {
  test(`with the setting on, a log and its span sent in two batches (${order}) join as on Postgres`, {
    skip,
  }, async () => {
    const runs: Awaited<ReturnType<typeof stored>>[] = [];
    for (const only of [false, true]) {
      await truncate();
      const deployment = await setupDeployment();
      setOnly(only);
      try {
        if (order === "spans, then logs") {
          await ingestTraces(deployment, [modelCallBody()]);
          await ingestLogs(deployment, [logsBody()]);
        } else {
          await ingestLogs(deployment, [logsBody()]);
          await ingestTraces(deployment, [modelCallBody()]);
        }
        runs.push(await stored(deployment));
      } finally {
        setOnly(false);
        await deployment.client.close();
      }
    }
    const [off, on] = runs;
    assert.ok(off && on);
    assert.equal((on as Record<string, string[]>).events?.length, 1, "one model call");
    // The call carries the content of the log: the join read the stored half from ClickHouse.
    assert.match((on as Record<string, string[]>).events?.[0] ?? "", /inference|input|messages/);
    assert.deepEqual(on, off);
  });
}

test("with the setting on, a replay in mode FILL restores what is missing and counts nothing", {
  skip,
}, async () => {
  await truncate();
  const deployment = await setupDeployment();
  setOnly(true);
  try {
    const envelopes: Envelope[] = [];
    const queue = { publish: async (envelope: Envelope) => void envelopes.push(envelope) };
    await ingestTraces(deployment, [modelCallBody()], queue);
    await ingestLogs(deployment, [logsBody()], queue);
    await deliver(envelopeHandler(deployment), envelopes);
    const before = await stored(deployment);
    const usage = await usageOf(deployment);
    assert.equal(before.spans.length, 1);
    assert.equal(before.logs.length, 3);
    assert.ok(before.trace_events.length > 0, "the bridge made trace events");
    // Lost rows: the span, the logs and the trace events are gone from ClickHouse.
    for (const table of ["spans", "logs", "trace_events", "trace_event_hits"])
      await ch.client.command({
        query: `ALTER TABLE ${table} DELETE WHERE 1 SETTINGS mutations_sync = 2`,
      });
    await deliver(replayHandler(deployment), envelopes);
    assert.deepEqual(await stored(deployment), before);
    assert.equal(await usageOf(deployment), usage, "a replay counts nothing");
    // A second FILL finds everything there and adds no row.
    await deliver(replayHandler(deployment), envelopes);
    assert.deepEqual(await stored(deployment), before);
    for (const table of ["spans", "logs", "trace_events"]) {
      const [row] = (await (
        await ch.client.query({ query: `SELECT count() AS n FROM ${table}`, format: "JSONEachRow" })
      ).json()) as { n: string }[];
      assert.equal(
        Number(row?.n),
        before[table as "spans" | "logs" | "trace_events"].length,
        `${table}: the second FILL wrote no row`,
      );
    }
  } finally {
    setOnly(false);
    await deployment.client.close();
  }
});

test("with the setting on, the previews of a session key and of a decision are the ones of Postgres", {
  skip,
}, async () => {
  const now = new Date(Date.UTC(2026, 11, 2));
  const keys = ["app.conversation", "app.thread"];
  const mapping: DecisionMapping = {
    name: "route",
    afterTool: "search",
    fields: { input: "app.routed", skipped: "app.skipped" },
  };
  const results: unknown[] = [];
  for (const only of [false, true]) {
    await truncate();
    const deployment = await setupDeployment();
    setOnly(only);
    try {
      await insertOtelSpans(P, previewSpans(), deployment.db);
      results.push({
        sessions: await previewSessionKeys(P, keys, { db: deployment.db, now }),
        sample: await previewSessionKeys(P, keys, {
          db: deployment.db,
          now,
          limits: { traces: 2, spans: 5 },
        }),
        decision: await previewDecisionMapping(P, mapping, { db: deployment.db, now }),
      });
    } finally {
      setOnly(false);
      await deployment.client.close();
    }
  }
  const [off, on] = results as { sessions: { tracesRead: number } }[];
  assert.ok(off && on);
  assert.ok(off.sessions.tracesRead >= 4, "the sample reads the traces");
  assert.deepEqual(on, off);
});

/** Traces with keys in each place the preview tells apart. */
function previewSpans(): NewOtelSpan[] {
  const rows: NewOtelSpan[] = [];
  let n = 0;
  const add = (trace: string, over: Partial<NewOtelSpan>) => {
    n += 1;
    const startedAt = new Date(Date.UTC(2026, 11, 1, 10, 0, n, 123));
    const hex = n.toString(16).padStart(12, "0");
    rows.push({
      id: `00000000-0000-4000-8000-${hex}`,
      projectId: P,
      receivedAt: startedAt,
      traceId: trace,
      spanId: hex.padStart(16, "0"),
      parentSpanId: null,
      name: "agent.run",
      kind: 1,
      spanClass: "other",
      startedAt,
      endedAt: new Date(startedAt.getTime() + 100),
      durationMs: 100,
      statusCode: 1,
      ...over,
      attributes: { "app.name": "demo", ...over.attributes },
    });
  };
  // The root's value wins; a child has another (two values).
  add("t1", { attributes: { "app.conversation": "  c-1  " } });
  add("t1", { parentSpanId: "x", attributes: { "app.conversation": "c-2", "app.routed": true } });
  // Only the second key, as a number; a session id stored with a rank.
  add("t2", { attributes: { "app.thread": 42 }, sessionId: "s-2", sessionKeyRank: 1 });
  add("t2", { parentSpanId: "x", sessionId: "s-other", sessionKeyRank: null });
  // A masked value, a blank value, an object value (not a scalar: not read).
  add("t3", { attributes: { "app.conversation": "[EMAIL]" } });
  add("t4", { attributes: { "app.conversation": "   ", "app.thread": { a: 1 } } });
  // A long value is cut to 256 characters; a tool call of the decision.
  add("t5", { attributes: { "app.conversation": "é".repeat(300) } });
  add("t5", {
    parentSpanId: "y",
    spanClass: "tool",
    attributes: { "gen_ai.tool.name": "search", "app.routed": "yes", "app.skipped": false },
  });
  return rows;
}

function replayHandler(deployment: Deployment): EnvelopeHandler {
  const quiet = { touchApiKeyAt: async () => ({ first: false }) };
  return createEnvelopeHandler({
    findProject: async () => ({ organization: { id: ORG } as never }),
    traces: (envelope, context) =>
      processTraces(
        envelope,
        context,
        processTracesDeps(deployment, { ...quiet, incrementEventUsage: undefined }),
      ),
    logs: (envelope, context) => processLogs(envelope, context, processLogsDeps(deployment, quiet)),
    events: (envelope, context) =>
      processEvents(envelope, context, processEventsDeps(deployment, quiet)),
  });
}

async function deliver(handler: EnvelopeHandler, envelopes: Envelope[]): Promise<void> {
  for (const envelope of envelopes) {
    const result = await handler(envelope, { attempt: 1 } as never);
    assert.equal(result.outcome, "ack", JSON.stringify(result));
  }
}
