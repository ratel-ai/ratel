import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { seedSpans, seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  readTraceSummaries,
  truncateTraceTables,
  updateClickHouse,
} from "@/lib/synthesis/traces/clickhouse-test-reads";
import { backfillTraceSummaryFilters } from "@/lib/synthesis/traces/summary-filters-backfill";

/**
 * RC-505 m1: summary rows written before migration 0097 carry the column
 * defaults (no models, tools, service or environment). The one-off backfill
 * recomputes them in (project_id, trace_id) batches, never through the sweep
 * cursor. The spans and summaries are seeded in ClickHouse, where it reads them.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT_A = "11111111-1111-4111-8111-11111111111a";
const PROJECT_B = "11111111-1111-4111-8111-11111111111b";
const CUTOFF = new Date("2026-11-10T00:00:00.000Z");

type Db = Parameters<typeof backfillTraceSummaryFilters>[0];

test("the backfill fills the filter columns of rows older than the cutoff, a batch at a time", async () => {
  const { client, db } = await seeded();
  try {
    const batches: number[] = [];
    const result = await backfillTraceSummaryFilters(db, {
      before: CUTOFF,
      batchSize: 2,
      onBatch: (progress) => batches.push(progress.traces),
    });
    assert.deepEqual(result, { traces: 3, batches: 2 });
    assert.deepEqual(batches, [2, 3]);
    assert.deepEqual(await columns(), [
      {
        trace: "a1",
        models: ["gpt-4o"],
        tools: ["lookup"],
        service: "support",
        environment: "prod",
      },
      { trace: "a2", models: ["claude"], tools: [], service: "support", environment: null },
      { trace: "b1", models: ["gpt-4o-mini"], tools: [], service: "billing", environment: null },
      // Written after the cutoff: the sweep already filled it, the backfill leaves it.
      { trace: "b2", models: [], tools: [], service: null, environment: null },
    ]);
  } finally {
    await client.close();
  }
});

test("a dry run counts the rows and writes nothing", async () => {
  const { client, db } = await seeded();
  try {
    const before = await columns();
    assert.deepEqual(
      await backfillTraceSummaryFilters(db, { before: CUTOFF, batchSize: 2, dryRun: true }),
      {
        traces: 3,
        batches: 2,
      },
    );
    assert.deepEqual(await columns(), before);
  } finally {
    await client.close();
  }
});

test("a re-run with the same cutoff resumes: rows it already recomputed are skipped", async () => {
  const { client, db } = await seeded();
  try {
    await backfillTraceSummaryFilters(db, { before: CUTOFF });
    const after = await columns();
    assert.deepEqual(await backfillTraceSummaryFilters(db, { before: CUTOFF }), {
      traces: 0,
      batches: 0,
    });
    assert.deepEqual(await columns(), after);
  } finally {
    await client.close();
  }
});

async function seeded(): Promise<{ client: PGlite; db: Db }> {
  // The backfill walks every project's summaries.
  await truncateTraceTables();
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Org', 'org');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT_A}', '${ORG}', 'A', 'a'), ('${PROJECT_B}', '${ORG}', 'B', 'b');
  `);
  await spans([
    [
      PROJECT_A,
      "a1",
      "s1",
      null,
      "invoke_agent",
      "other",
      null,
      "support",
      { "deployment.environment.name": "prod" },
    ],
    [PROJECT_A, "a1", "s2", "s1", "chat", "llm_call", "gpt-4o", "support", {}],
    [PROJECT_A, "a1", "s3", "s1", "execute_tool lookup", "tool", null, "support", {}],
    [PROJECT_A, "a2", "s4", null, "chat", "llm_call", "claude", "support", {}],
    [PROJECT_B, "b1", "s5", null, "chat", "llm_call", "gpt-4o-mini", "billing", {}],
    [PROJECT_B, "b2", "s6", null, "chat", "llm_call", "gpt-4o", "billing", {}],
  ]);
  // Summary rows as migration 0097 leaves them: the new columns at their defaults.
  const old = new Date(CUTOFF.getTime() - 86_400_000);
  const fresh = new Date(CUTOFF.getTime() + 60_000);
  const summary = (projectId: string, traceId: string, updatedAt: Date) => ({
    projectId,
    traceId,
    startedAt: old,
    durationMs: 1,
    hasError: false,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: "0",
    spansMaxReceivedAt: old,
    updatedAt,
  });
  await seedTraceSummaries([
    summary(PROJECT_A, "a1", old),
    summary(PROJECT_A, "a2", old),
    summary(PROJECT_B, "b1", old),
    summary(PROJECT_B, "b2", fresh),
  ]);
  return { client, db: drizzle(client, { schema }) as unknown as Db };
}

type SpanRow = [
  string,
  string,
  string,
  string | null,
  string,
  string,
  string | null,
  string,
  Record<string, string>,
];

async function spans(rows: SpanRow[]): Promise<void> {
  const at = new Date(CUTOFF.getTime() - 86_400_000);
  await seedSpans(
    rows.map(
      (
        [projectId, traceId, spanId, parent, name, spanClass, model, service, attributes],
        index,
      ) => ({
        id: `c0000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        projectId,
        traceId,
        spanId,
        parentSpanId: parent,
        name,
        kind: 1,
        spanClass,
        startedAt: at,
        endedAt: at,
        durationMs: 1,
        statusCode: 0,
        model,
        serviceName: service,
        attributes,
        receivedAt: at,
      }),
    ),
  );
}

async function columns() {
  return (await readTraceSummaries()).map((row) => ({
    trace: row.traceId,
    models: row.models,
    tools: row.tools,
    service: row.serviceName,
    environment: row.environment,
  }));
}

test("the backfill fills the agents and MCP servers of old rows from their spans' entity dimensions (RC-790)", async () => {
  const { client, db } = await seeded();
  try {
    // As `backfill:entity-dimensions` leaves the spans: it does not touch received_at, so the sweep does not see them.
    await updateClickHouse("spans", "agent_key = 'support'", "trace_id IN ('a1', 'a2', 'b2')");
    await updateClickHouse("spans", "agent_key = 'researcher'", "span_id = 's2'");
    await updateClickHouse(
      "spans",
      "mcp_server = 'orders-mcp', mcp_role = 'consumed'",
      "span_id = 's3'",
    );
    await backfillTraceSummaryFilters(db, { before: CUTOFF, batchSize: 2 });
    const rows = (await readTraceSummaries()).map((row) => ({
      trace: row.traceId,
      agents: row.agents,
      mcp_servers: row.mcpServers,
    }));
    assert.deepEqual(rows, [
      { trace: "a1", agents: ["researcher", "support"], mcp_servers: ["orders-mcp"] },
      { trace: "a2", agents: ["support"], mcp_servers: [] },
      { trace: "b1", agents: [], mcp_servers: [] },
      // Written after the cutoff: left for the sweep.
      { trace: "b2", agents: [], mcp_servers: [] },
    ]);
  } finally {
    await client.close();
  }
});
