import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import { otelSpanRowId } from "@/lib/ingest/otlp/span-rows";
import { recordPropertyKeys, setTracePropertyState } from "@/lib/ingest/properties/store";
import { ingestPropertyExport, propertyExport } from "@/lib/ingest/properties/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { repriceStored } from "@/lib/synthesis/model-pricing/reprice";
import { backfillTraceProperties } from "@/lib/synthesis/traces/property-backfill";
import { erasePropertyValues } from "@/lib/synthesis/traces/property-values";
import { backfillSessionUserIds } from "@/lib/synthesis/traces/session-user-backfill";
import { backfillSpanAttributes } from "@/lib/synthesis/traces/span-attribute-backfill";
import { backfillTraceSummaryFilters } from "@/lib/synthesis/traces/summary-filters-backfill";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import { buildQueuedAgentRuns, type RollupCursor } from "./agent-run-rollup";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "./test-support";

/**
 * The jobs that change stored spans and summaries in place: each runs its Postgres SQL on a stage
 * of ClickHouse rows (`synthesis/traces/clickhouse-stage.ts`). The `spans` and `traces` rows each
 * scenario leaves are compared with a snapshot (`stage-jobs.integration.test.ts.snapshot`),
 * recorded when Postgres still held the trace data and both stores gave these rows (RTL-2281).
 * Update it with `--test-update-snapshots` only for a change of the rows that is meant. Against
 * `TEST_CLICKHOUSE_URL`.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";
const DAY = Date.UTC(2026, 11, 1, 10);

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

type Snapshot = { spans: string[]; traces: string[]; postgres: number };

/** Runs a scenario on empty stores and returns what it gives. */
async function run(scenario: (db: Db, snap: () => Promise<Snapshot>) => Promise<unknown[]>) {
  for (const table of ["spans", "logs", "traces", "scores", "model_calls", "agent_run_rollup"])
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  for (const table of ["agent_run_marks", "agent_run_rollup_queue"])
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${P}', '${ORG}', 'Agent', 'agent');
  `);
  const db = drizzle(client, { schema }) as unknown as Db;
  try {
    return await scenario(db, () => snapshot());
  } finally {
    await client.close();
  }
}

async function snapshot(): Promise<Snapshot> {
  return {
    spans: await chRows("SELECT * EXCEPT (version) FROM spans FINAL WHERE is_deleted = 0"),
    traces: await chRows(
      "SELECT * EXCEPT (version, updated_at) FROM traces FINAL WHERE is_deleted = 0",
    ),
    postgres: 0,
  };
}

async function chRows(query: string): Promise<string[]> {
  const result = await ch.client.query({ query, format: "JSONEachRow" });
  return ((await result.json()) as Record<string, unknown>[])
    .map((row) => JSON.stringify(row))
    .sort();
}

const sweep = (db: Db) => refreshTraceSummaries({ visibilityLagMs: 0 }, db);

test("a trace sent in three batches has the summary, and a moved start leaves one live row", {
  skip,
}, async (t) => {
  const on = await run(async (db, snap) => {
    const steps: unknown[] = [];
    await insertOtelSpans(P, [span(1, "t1", { model: "gpt-5.5", inputTokens: 10 })], db);
    await sweep(db);
    steps.push(await snap());
    await insertOtelSpans(
      P,
      [span(2, "t1", { parentSpanId: spanId(1), spanClass: "tool", name: "search" })],
      db,
    );
    await sweep(db);
    steps.push(await snap());
    // A root that began the day before: the summary's start moves to another day.
    await insertOtelSpans(
      P,
      [span(3, "t1", { startedAt: new Date(DAY - 86_400_000), name: "agent.run" })],
      db,
    );
    await sweep(db);
    steps.push(await snap());
    const live = await chRows(
      "SELECT count() AS n FROM traces FINAL WHERE trace_id = 't1' AND is_deleted = 0",
    );
    steps.push(live);
    return steps;
  });
  assert.equal((on[2] as Snapshot).traces.length, 1);
  assert.match((on[2] as Snapshot).traces[0] ?? "", /"started_at":"2026-11-30/);
  assertSnapshot(t, on);
  assert.deepEqual(on[3], ['{"n":1}']);
});

test("a reprice gives the rows of the snapshot, and the rollup shows the new cost", {
  skip,
}, async (t) => {
  const on = await run(async (db, snap) => {
    await insertOtelSpans(
      P,
      [
        span(1, "t1", { agentKey: "planner", operationName: "invoke_agent" }),
        span(2, "t1", {
          parentSpanId: spanId(1),
          agentKey: "planner",
          spanClass: "llm_call",
          model: "gpt-5.5",
          inputTokens: 1000,
          outputTokens: 100,
          costUsd: "9.000000",
        }),
      ],
      db,
    );
    await sweep(db);
    await buildQueuedAgentRuns(ch.client, memoryCursor(), { lagMs: 0 });
    const rollupBefore = await chRows("SELECT runs FROM agent_run_rollup FINAL");
    const result = await repriceStored(db, { projectId: P });
    await buildQueuedAgentRuns(ch.client, memoryCursor(), { lagMs: 0 });
    const rollupAfter = await chRows("SELECT runs FROM agent_run_rollup FINAL");
    return [result.spans, await snap(), rollupBefore, rollupAfter];
  });
  assert.equal(on[0], 1, "the reprice changes the call's cost");
  assert.doesNotMatch((on[1] as Snapshot).spans.join(), /"cost_usd":9/);
  assert.notDeepEqual(on[3], on[2], "the rollup shows the new cost");
  assertSnapshot(t, on);
});

test("the session and end user backfill gives the rows of the snapshot", { skip }, async (t) => {
  const on = await run(async (db, snap) => {
    await insertOtelSpans(P, [span(1, "t1"), span(2, "t1", { parentSpanId: spanId(1) })], db);
    await sweep(db);
    await ch.client.command({ query: "TRUNCATE TABLE trace_events" });
    await ch.client.command({
      query: `INSERT INTO trace_events (project_id, id, type, session_id, occurred_at, received_at, event_time, ingest_source, client_event_id, trace_id, end_user_id, payload, version)
          VALUES ('${P}', 'e-1', 'search', 'conv-1', '2026-12-01 10:00:00', '2026-12-01 10:00:00', '2026-12-01 10:00:00', 'runtime', 'e-1', 't1', 'user-1', '{}', 1)`,
    });
    const result = await backfillSessionUserIds(db, { projectId: P, apply: true });
    return [result, await snap()];
  });
  assert.deepEqual(on[0], { traces: 1, spans: 2, summaries: 1, batches: 1 });
  assert.match((on[1] as Snapshot).traces.join(), /"session_id":"conv-1"/);
  assertSnapshot(t, on);
});

test("the property backfill of older traces gives the rows of the snapshot", {
  skip,
}, async (t) => {
  const on = await run(async (db, snap) => {
    await insertOtelSpans(
      P,
      [
        span(1, "t1", {
          attributes: { "app.plan": "pro" },
          statusMessage: "Provider returned 503",
        }),
        span(2, "t2"),
      ],
      db,
    );
    await sweep(db);
    await recordPropertyKeys(P, [{ name: "app.plan", source: "user", count: 1 }], db);
    await setTracePropertyState(P, "app.plan", "indexed", db);
    const result = await backfillTraceProperties(db, { projectId: P, apply: true });
    return [result.spans, result.summaries, await snap()];
  });
  assert.deepEqual(on.slice(0, 2), [1, 1]);
  assert.match((on[2] as Snapshot).traces.join(), /"properties":\{"app.plan":"pro"\}/);
  assert.match((on[2] as Snapshot).spans.join(), /"status_message":"Provider returned 503"/);
  assertSnapshot(t, on);
});

test("the span attribute backfill from the raw store gives the rows of the snapshot", {
  skip,
}, async (t) => {
  const trace = "2f131929ea05fadfc05999420733677e";
  const on = await run(async (db, snap) => {
    await ingestPropertyExport(db, propertyExport(trace), { projectId: P });
    // Spans stored before their keys were kept: the stored attributes lack them.
    await ch.client.command({
      query:
        "ALTER TABLE spans UPDATE attributes = map(), attributes_json = '{}' WHERE 1 SETTINGS mutations_sync = 2",
    });
    const result = await backfillSpanAttributes(db, { projectId: P, apply: true });
    const spans = (await snap()).spans.map((row) => {
      const { received_at: _received, ...rest } = JSON.parse(row) as Record<string, unknown>;
      return JSON.stringify(rest);
    });
    return [result.spans, spans];
  });
  assert.ok((on[0] as number) > 0, "the backfill fills spans");
  assert.match((on[1] as string[]).join(), /app\.plan/);
  assertSnapshot(t, on);
});

test("the erase of a trace property gives the rows of the snapshot and the counts", {
  skip,
}, async (t) => {
  const on = await run(async (db, snap) => {
    const plan = { "app.plan": "pro", "app.tier": "gold" };
    await insertOtelSpans(
      P,
      [
        span(1, "t1", { properties: plan }),
        span(2, "t1", { parentSpanId: spanId(1), properties: plan }),
        span(3, "t2", { properties: { "app.plan": "free" } }),
        span(4, "t3", { properties: { "app.tier": "gold" } }),
      ],
      db,
    );
    await sweep(db);
    const before = await snap();
    // Pages of one trace and of one row: the erase walks them all.
    const counts = await erasePropertyValues(db, P, "app.plan", 1);
    return [before.traces.join().includes("app.plan"), counts, await snap()];
  });
  assert.equal(on[0], true, "the summaries held the key");
  assert.deepEqual(on[1], { spans: 3, traces: 2 });
  assert.doesNotMatch(JSON.stringify(on[2]), /app\.plan/);
  assert.match(JSON.stringify(on[2]), /app\.tier/);
  assertSnapshot(t, on);
});

test("the summary filters backfill gives the rows of the snapshot", { skip }, async (t) => {
  const on = await run(async (db, snap) => {
    await insertOtelSpans(P, [span(1, "t1", { model: "gpt-5.5" }), span(2, "t2")], db);
    await sweep(db);
    const result = await backfillTraceSummaryFilters(db, { before: new Date(Date.now() + 60_000) });
    return [result, await snap()];
  });
  assert.deepEqual(on[0], { traces: 2, batches: 1 });
  assertSnapshot(t, on);
});

function spanId(n: number): string {
  return n.toString(16).padStart(16, "0");
}

function span(n: number, trace: string, overrides: Partial<NewOtelSpan> = {}): NewOtelSpan {
  const startedAt = new Date(DAY + n * 1000);
  return {
    id: otelSpanRowId(P, { traceId: trace, spanId: spanId(n) }),
    projectId: P,
    // Long before the sweep's lag: the sweep sees it at once.
    receivedAt: new Date(DAY + n * 60_000),
    traceId: trace,
    spanId: spanId(n),
    parentSpanId: null,
    name: "step",
    kind: 1,
    spanClass: "other",
    startedAt,
    endedAt: new Date(startedAt.getTime() + 100),
    durationMs: 100,
    statusCode: 1,
    ...overrides,
    attributes: { "app.name": "demo", ...overrides.attributes },
  };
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

/** `t.assert.snapshot` (Node 22.3+), which the installed `@types/node` does not type yet. */
function assertSnapshot(t: { assert: unknown }, value: unknown): void {
  (t.assert as { snapshot(value: unknown): void }).snapshot(value);
}
