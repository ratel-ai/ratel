import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  readTraceSummaries,
  testClickHouseClient,
  truncateTraceTables,
} from "@/lib/synthesis/traces/clickhouse-test-reads";
import { refreshTraceSummaries, type TraceSummaryRefreshDb } from "./summary-refresh";

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";

type TestDb = TraceSummaryRefreshDb &
  NonNullable<Parameters<typeof insertOtelSpans>[2]> &
  Pick<ReturnType<typeof getDb>, "select">;

// Every span of one export shares one microsecond receipt time (`received_at`, DateTime64(6)).
// A cursor kept at millisecond precision sits before that timestamp and re-reads the same spans.
test("spans that share a microsecond receipt time are swept once, then the sweep catches up", async () => {
  // The sweep walks every project's spans: it starts from an empty ClickHouse.
  await truncateTraceTables();
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug)
    values ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent');
  `);
  const db = drizzle(client, { schema }) as unknown as TestDb;
  await insertOtelSpans(
    PROJECT_ID,
    [1, 2, 3, 4, 5].map((n) => span(n)),
    db,
  );
  await testClickHouseClient().command({
    query: `ALTER TABLE spans UPDATE received_at = toDateTime64('2026-07-30 08:00:02.123456', 6, 'UTC')
      WHERE project_id = '${PROJECT_ID}' SETTINGS mutations_sync = 2`,
  });

  const result = await refreshTraceSummaries(
    // A budget no batch reaches: the catch-up is what is checked, not the clock.
    { visibilityLagMs: 0, batchSize: 2, timeBudgetMs: 120_000 },
    db,
  );

  assert.equal(result.caughtUp, true);
  assert.equal(result.spansScanned, 5);
  assert.equal((await readTraceSummaries(PROJECT_ID)).length, 5);
});

function span(n: number): NewOtelSpan {
  const hex = n.toString(16);
  const startedAt = new Date("2026-07-30T10:00:00.000Z");
  return {
    id: `00000000-0000-8000-8000-${hex.padStart(12, "0")}`,
    projectId: PROJECT_ID,
    traceId: hex.padStart(32, "0"),
    spanId: hex.padStart(16, "0"),
    parentSpanId: null,
    name: "agent.run",
    kind: 1,
    spanClass: "other",
    startedAt,
    endedAt: new Date(startedAt.getTime() + 100),
    durationMs: 100,
    statusCode: 1,
    serviceName: "fixture-agent",
    scopeName: "fixture",
    operationName: null,
    providerName: null,
    model: null,
    inputTokens: null,
    outputTokens: null,
    cachedTokens: null,
    reasoningTokens: null,
    costUsd: null,
    searchOrigin: null,
    searchTarget: null,
    searchQuery: null,
    searchTopK: null,
    searchHitCount: null,
    experimentName: null,
    experimentArm: null,
    experimentRole: null,
    experimentAttrs: {},
    attributes: {},
    attrsTruncated: false,
  };
}
