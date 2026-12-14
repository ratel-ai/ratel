import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { resetConfigForTests } from "@/config";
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
 * RTL-2251, the jobs that change stored spans and summaries in place, with
 * `telemetry.clickhouse.only`: each runs its Postgres SQL on a stage of ClickHouse rows
 * (`synthesis/traces/clickhouse-stage.ts`) and leaves the ClickHouse rows that it leaves with both
 * stores written. Each scenario runs twice, with the setting off (both stores) and on, and the
 * `spans` and `traces` rows are compared. Against `TEST_CLICKHOUSE_URL`.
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
  setOnly(false);
  await restore();
  await ch.drop();
});

function setOnly(on: boolean): void {
  if (on) process.env.CLICKHOUSE_ONLY = "1";
  else delete process.env.CLICKHOUSE_ONLY;
  resetConfigForTests();
}

type Snapshot = { spans: string[]; traces: string[]; postgres: number };

/** Runs a scenario with the setting off, then on, each on empty stores; their snapshots. */
async function bothWays(
  scenario: (db: Db, client: PGlite, snap: () => Promise<Snapshot>) => Promise<unknown[]>,
): Promise<[unknown[], unknown[]]> {
  const runs: unknown[][] = [];
  for (const only of [false, true]) {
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
    setOnly(only);
    try {
      runs.push(await scenario(db, client, () => snapshot(client)));
      if (only) {
        const { rows } = await client.query<{ n: number }>(
          "select (select count(*) from otel_spans) + (select count(*) from otel_trace_summaries) as n",
        );
        assert.equal(Number(rows[0]?.n), 0, "Postgres holds no span and no summary");
      }
    } finally {
      setOnly(false);
      await client.close();
    }
  }
  return [runs[0] ?? [], runs[1] ?? []];
}

async function snapshot(_client: PGlite): Promise<Snapshot> {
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

test("with the setting on, a trace sent in three batches has the summary of both stores, and a moved start leaves one live row", {
  skip,
}, async () => {
  const [off, on] = await bothWays(async (db, _client, snap) => {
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
  assert.equal((off[2] as Snapshot).traces.length, 1);
  assert.match((off[2] as Snapshot).traces[0] ?? "", /"started_at":"2026-11-30/);
  assert.deepEqual(on, off);
  assert.deepEqual(on[3], ['{"n":1}']);
});

test("with the setting on, a reprice gives the rows of both stores, and the rollup shows the new cost", {
  skip,
}, async () => {
  const [off, on] = await bothWays(async (db, _client, snap) => {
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
  assert.equal(off[0], 1, "the reprice changes the call's cost");
  assert.doesNotMatch((on[1] as Snapshot).spans.join(), /"cost_usd":9/);
  assert.notDeepEqual(on[3], on[2], "the rollup shows the new cost");
  assert.deepEqual(on, off);
});

test("with the setting on, the session and end user backfill gives the rows of both stores", {
  skip,
}, async () => {
  const [off, on] = await bothWays(async (db, client, snap) => {
    await insertOtelSpans(P, [span(1, "t1"), span(2, "t1", { parentSpanId: spanId(1) })], db);
    await sweep(db);
    // With the setting on, trace events live in ClickHouse only (RTL-2269), so the event is
    // seeded there; with it off, in Postgres.
    await ch.client.command({ query: "TRUNCATE TABLE trace_events" });
    if (process.env.CLICKHOUSE_ONLY)
      await ch.client.command({
        query: `INSERT INTO trace_events (project_id, id, type, session_id, occurred_at, received_at, event_time, ingest_source, client_event_id, trace_id, end_user_id, payload, version)
          VALUES ('${P}', 'e-1', 'search', 'conv-1', '2026-12-01 10:00:00', '2026-12-01 10:00:00', '2026-12-01 10:00:00', 'runtime', 'e-1', 't1', 'user-1', '{}', 1)`,
      });
    else
      await client.exec(`
        insert into trace_events (id, payload, project_id, type, client_event_id, trace_id, session_id, end_user_id, occurred_at, ingest_source)
        values (gen_random_uuid(), '{}'::jsonb, '${P}', 'search', 'e-1', 't1', 'conv-1', 'user-1', '2026-12-01T10:00:00Z', 'runtime')`);
    const result = await backfillSessionUserIds(db, { projectId: P, apply: true });
    return [result, await snap()];
  });
  assert.deepEqual(off[0], { traces: 1, spans: 2, summaries: 1, batches: 1 });
  assert.match((on[1] as Snapshot).traces.join(), /"session_id":"conv-1"/);
  assert.deepEqual(on, off);
});

test("with the setting on, the property backfill of older traces gives the rows of both stores", {
  skip,
}, async () => {
  const [off, on] = await bothWays(async (db, _client, snap) => {
    await insertOtelSpans(
      P,
      [span(1, "t1", { attributes: { "app.plan": "pro" } }), span(2, "t2")],
      db,
    );
    await sweep(db);
    await recordPropertyKeys(P, [{ name: "app.plan", source: "user", count: 1 }], db);
    await setTracePropertyState(P, "app.plan", "indexed", db);
    const result = await backfillTraceProperties(db, { projectId: P, apply: true });
    return [result.spans, result.summaries, await snap()];
  });
  assert.deepEqual(off.slice(0, 2), [1, 1]);
  assert.match((on[2] as Snapshot).traces.join(), /"properties":\{"app.plan":"pro"\}/);
  assert.deepEqual(on, off);
});

test("with the setting on, the span attribute backfill from the raw store gives the rows of both stores", {
  skip,
}, async () => {
  const trace = "2f131929ea05fadfc05999420733677e";
  const [off, on] = await bothWays(async (db, client, snap) => {
    await ingestPropertyExport(db, propertyExport(trace), { projectId: P });
    // Spans stored before their keys were kept: the stored attributes lack them.
    if (process.env.CLICKHOUSE_ONLY)
      await ch.client.command({
        query:
          "ALTER TABLE spans UPDATE attributes = map(), attributes_json = '{}' WHERE 1 SETTINGS mutations_sync = 2",
      });
    else await client.exec("update otel_spans set attributes = '{}'::jsonb");
    const result = await backfillSpanAttributes(db, { projectId: P, apply: true });
    const spans = (await snap()).spans.map((row) => {
      const { received_at: _received, ...rest } = JSON.parse(row) as Record<string, unknown>;
      return JSON.stringify(rest);
    });
    return [result.spans, spans];
  });
  assert.ok((off[0] as number) > 0, "the backfill fills spans");
  assert.match((on[1] as string[]).join(), /app\.plan/);
  assert.deepEqual(on, off);
});

test("with the setting on, the erase of a trace property gives the rows and the counts of both stores", {
  skip,
}, async () => {
  const [off, on] = await bothWays(async (db, _client, snap) => {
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
  assert.equal(off[0], true, "the summaries held the key");
  assert.deepEqual(off[1], { spans: 3, traces: 2 });
  assert.doesNotMatch(JSON.stringify(on[2]), /app\.plan/);
  assert.match(JSON.stringify(on[2]), /app\.tier/);
  assert.deepEqual(on, off);
});

test("with the setting on, the summary filters backfill gives the rows of both stores", {
  skip,
}, async () => {
  const [off, on] = await bothWays(async (db, _client, snap) => {
    await insertOtelSpans(P, [span(1, "t1", { model: "gpt-5.5" }), span(2, "t2")], db);
    await sweep(db);
    const result = await backfillTraceSummaryFilters(db, { before: new Date(Date.now() + 60_000) });
    return [result, await snap()];
  });
  assert.deepEqual(off[0], { traces: 2, batches: 1 });
  assert.deepEqual(on, off);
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
