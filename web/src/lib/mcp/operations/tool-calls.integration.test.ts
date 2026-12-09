import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { RuntimeEventsDb } from "@/lib/ingest/runtime-events/queries";
import { listToolCallStats } from "@/lib/ingest/runtime-events/tool-call-stats";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { toolCallOperations } from "@/lib/mcp/operations/tool-calls";
import { buildRegistry } from "@/lib/mcp/registry";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";

// RP-1805: get_tool_call_stats answers for a project that sends only SDK events (no event_metrics).

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-11-05T12:00:00.000Z");
const quiet = { warn: () => {}, error: () => {}, info: () => {} } as never;
const auth: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT_ID,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: ORG_ID, slug: "acme", effectivePlan: "pro" },
};

async function sdkOnlyProject(): Promise<RuntimeEventsDb> {
  const client = await createMigratedPGlite();
  const facts = [
    ["invoke_end", "lookup_order", 200],
    ["invoke_end", "lookup_order", 400],
    ["invoke_error", "lookup_order", 600],
    ["invoke_end", "refund", 50],
  ]
    .map(
      ([type, tool, took], i) =>
        `('00000000-0000-8000-8000-00000000000${i + 1}', '${PROJECT_ID}', '${type}', '2026-11-05T10:00:00Z', '2026-11-05T10:00:01Z', 'runtime', 'c-${i}', '${tool}', ${took}, '{}')`,
    )
    .join(",");
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT_ID}', '${ORG_ID}', 'Main', 'main');
    insert into trace_events
      (id, project_id, type, occurred_at, received_at, ingest_source, client_event_id, tool_id, took_ms, payload)
    values ${facts};
  `);
  return drizzle(client, { schema }) as unknown as RuntimeEventsDb;
}

async function call(db: RuntimeEventsDb, params: Record<string, unknown>) {
  const operations = toolCallOperations({
    listToolCallStats: (projectId, filters) => listToolCallStats(projectId, filters, db),
    now: () => NOW,
  });
  return dispatchOperation("get_tool_call_stats", params, {
    registry: buildRegistry(operations),
    auth,
    logger: quiet,
  });
}

test("get_tool_call_stats: per-tool calls, errors, p50 and p95 for an SDK-only project", async () => {
  const db = await sdkOnlyProject();

  const result = await call(db, {});

  assert.equal(result.ok, true, JSON.stringify(result));
  const { data, window } = result as unknown as {
    data: { tools: unknown[]; source: string };
    window: { since: string; until: string };
  };
  assert.equal(data.source, "trace_events");
  assert.deepEqual(data.tools, [
    {
      toolId: "lookup_order",
      calls: 3,
      errors: 1,
      errorRate: 0.333,
      p50Ms: 400,
      p95Ms: 580,
      sdkCalls: 3,
      otlpCalls: 0,
    },
    {
      toolId: "refund",
      calls: 1,
      errors: 0,
      errorRate: 0,
      p50Ms: 50,
      p95Ms: 50,
      sdkCalls: 1,
      otlpCalls: 0,
    },
  ]);
  // Default window: the last 7 days up to now.
  assert.deepEqual(window, { since: "2026-10-29T12:00:00.000Z", until: NOW.toISOString() });
});

test("get_tool_call_stats: an exact window that misses the calls returns no rows", async () => {
  const db = await sdkOnlyProject();

  const result = await call(db, {
    since: "2026-11-05T10:00:01.000Z",
    until: "2026-11-05T11:00:00.000Z",
  });

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual((result as unknown as { data: { tools: unknown[] } }).data.tools, []);
});
