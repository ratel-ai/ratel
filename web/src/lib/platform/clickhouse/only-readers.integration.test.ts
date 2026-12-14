import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { resetConfigForTests } from "@/config";
import { LOCAL_ORGANIZATION_ID } from "@/lib/adapters/oss/session";
import { readSiteAgentFacts } from "@/lib/agents/demo/site-copilot";
import { readProjectBase } from "@/lib/console/onboarding/flow/read-project-base";
import { seedSiteCopilot } from "@/lib/console/seed/site-copilot-seed";
import {
  type Deployment,
  eventsBody,
  ingestEvents,
  ingestTraces,
  modelCallBody,
  setupDeployment,
} from "@/lib/ingest/queue/test-support";
import { reanalyzeStoredTraces } from "@/lib/ledger/turns/trace-reanalysis";
import { withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { loadSuggestedPrompts } from "@/lib/synthesis/playground/prompts";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "./test-support";

/**
 * RTL-2252, RTL-2289: the readers that the read guard (`read-guard.test.ts`) found with no ClickHouse path
 * now read ClickHouse when it holds the rows, and give what Postgres gives. The rows go to both
 * stores by the dual write; each reader then runs on Postgres and on ClickHouse. Against
 * `TEST_CLICKHOUSE_URL`; without it, nothing runs here.
 */

const P = "11111111-1111-4111-8111-111111111111";
const TRACE_ID = "0123456789abcdef0123456789abcdef";
/** The time of `modelCallBody`'s span. */
const START = new Date("2025-11-20T10:00:00Z");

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

/** A model call, a search and its summary, in both stores. */
async function deploymentWithRows(): Promise<Deployment> {
  for (const table of ["spans", "traces", "trace_events", "trace_event_hits"])
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  const deployment = await setupDeployment();
  await ingestTraces(deployment, [modelCallBody()]);
  await ingestEvents(deployment, [eventsBody(START.getTime())]);
  await refreshTraceSummaries({ visibilityLagMs: 0 }, deployment.db);
  return deployment;
}

const onBothStores = async <T>(work: () => Promise<T>) => ({
  postgres: await withTelemetryReads("postgres", work),
  clickhouse: await withTelemetryReads("clickhouse", work),
});

test("the alert baseline of onboarding reads the summaries of ClickHouse as Postgres", {
  skip,
}, async () => {
  const deployment = await deploymentWithRows();
  try {
    const now = new Date(START.getTime() + 86_400_000);
    const { postgres, clickhouse } = await onBothStores(() =>
      readProjectBase(P, now, deployment.db),
    );
    assert.deepEqual(postgres.traces, { traces: 1, days: 1 });
    assert.deepEqual(clickhouse, postgres);
  } finally {
    await deployment.client.close();
  }
});

test("the playground's frequent asks read the searches of ClickHouse as Postgres", {
  skip,
}, async () => {
  const deployment = await deploymentWithRows();
  try {
    const window = { since: new Date(START.getTime() - 3_600_000), until: new Date() };
    const { postgres, clickhouse } = await onBothStores(() =>
      loadSuggestedPrompts({ projectId: P, window, db: deployment.db }),
    );
    assert.ok(
      postgres.some((prompt) => prompt.text === "weather" && prompt.source === "frequent"),
      JSON.stringify(postgres),
    );
    assert.deepEqual(clickhouse, postgres);
  } finally {
    await deployment.client.close();
  }
});

test("with the setting on, the trace reanalysis reads the stored spans from ClickHouse", {
  skip,
}, async () => {
  const deployment = await deploymentWithRows();
  const deps = {
    db: deployment.db,
    logError: () => {},
    captureFailure: (error: unknown) => {
      throw error;
    },
  };
  try {
    const off = await reanalyzeStoredTraces(P, [TRACE_ID], deps);
    assert.equal(off.spans, 1);
    // Postgres keeps its rows here; the setting sends the read to ClickHouse all the same.
    setOnly(true);
    const on = await reanalyzeStoredTraces(P, [TRACE_ID], deps);
    assert.deepEqual(on, off);
  } finally {
    setOnly(false);
    await deployment.client.close();
  }
});

test("the project agent's demo reads its figures from the spans of ClickHouse as from Postgres", {
  skip,
}, async () => {
  for (const table of ["spans", "traces", "trace_events", "trace_event_hits"])
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  const client = await createMigratedPGlite();
  try {
    await client.exec(
      `insert into organizations (id, name, slug) values ('${LOCAL_ORGANIZATION_ID}', 'Acme', 'acme')`,
    );
    const db = drizzle(client, { schema }) as unknown as ReturnType<typeof getDb>;
    const anchorMs = Date.parse("2026-12-14T12:00:00Z");
    const { projectId } = await seedSiteCopilot(
      { organizationId: LOCAL_ORGANIZATION_ID, turns: 60, anchorMs },
      db,
    );
    const { postgres, clickhouse } = await onBothStores(() =>
      readSiteAgentFacts(projectId, anchorMs, db),
    );
    assert.ok(postgres.toolCalls > 0 && postgres.weekRuns > 0, JSON.stringify(postgres));
    assert.deepEqual(
      { ...clickhouse, failedTraceIds: [...clickhouse.failedTraceIds].sort() },
      { ...postgres, failedTraceIds: [...postgres.failedTraceIds].sort() },
    );
  } finally {
    await client.close();
  }
});
