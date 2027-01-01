import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { RuntimeEventsDb } from "@/lib/ingest/runtime-events/queries";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { defaultJoinsDeps, joinsOperations } from "@/lib/mcp/operations/joins";
import { defaultToolCallDeps, toolCallOperations } from "@/lib/mcp/operations/tool-calls";
import { buildRegistry, type McpOperation } from "@/lib/mcp/registry";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  countRuntimeEventsByTypeAndSubjectCh,
  countRuntimeEventsCh,
  getRuntimeEventCh,
  listRuntimeEventFacetsCh,
  listRuntimeEventsCh,
  listSkillRunCountsCh,
  listTelemetryDeclaredToolsCh,
  onTraceStore,
  summarizeRuntimeEventClientDropsCh,
  sumRuntimeEventClientDropsCh,
} from "./trace-events-clickhouse";

/**
 * The MCP operations read their trace events from ClickHouse (ADR-0025): `get_tool_call_stats`,
 * `get_improvement_signals`, `list_search_queries_for_skill`, the SDK events of Settings ›
 * Developer and the catalog's telemetry reads. The events and their hits are seeded in ClickHouse;
 * the SDK sources (`runtime_event_sources`) stay in Postgres.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-11-05T12:00:00.000Z");
const quiet = { warn: () => {}, error: () => {}, info: () => {} } as never;
const auth: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: ORG, slug: "acme", effectivePlan: "pro" },
};

let client: PGlite;
let db: RuntimeEventsDb;

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema }) as unknown as RuntimeEventsDb;
  await seed();
});

after(async () => {
  await client.close();
});

const WINDOW = { since: new Date("2026-11-01T00:00:00Z"), until: NOW };
const OP_WINDOW = { since: "2026-11-01T00:00:00.000Z", until: NOW.toISOString() };

test("get_tool_call_stats", async () => {
  const operations = toolCallOperations({ ...defaultToolCallDeps, now: () => NOW });
  const data = await dispatch(operations, "get_tool_call_stats", { ...OP_WINDOW });
  assert.ok(JSON.stringify(data).includes("lookup_order"));
  const one = await dispatch(operations, "get_tool_call_stats", { ...OP_WINDOW, toolId: "refund" });
  assert.ok(JSON.stringify(one).includes("refund"));
  assert.ok(!JSON.stringify(one).includes("lookup_order"));
});

test("get_improvement_signals and list_search_queries_for_skill", async () => {
  const operations = joinsOperations({ ...defaultJoinsDeps, listSkills: async () => [] });
  const signals = await dispatch(operations, "get_improvement_signals", { ...OP_WINDOW });
  const text = JSON.stringify(signals);
  assert.ok(text.includes("never_used") && text.includes("refund policy"));
  assert.ok(text.includes("lookup_order") && !text.includes('"skillName":"used"'));
  await dispatch(operations, "get_improvement_signals", { ...OP_WINDOW, endUserId: "u1" });
  const queries = await dispatch(operations, "list_search_queries_for_skill", {
    skillName: "never_used",
  });
  assert.ok(JSON.stringify(queries).includes("refund policy"));
});

test("the SDK events of Settings › Developer", async () => {
  const filters = { ...WINDOW, now: NOW };
  const listed = await onTraceStore((ch) => listRuntimeEventsCh(ch, db, PROJECT, filters));
  assert.ok(listed.length >= 5);
  assert.ok(!listed.some((row) => row.sourceId === "old-source"));
  await onTraceStore((ch) =>
    listRuntimeEventsCh(ch, db, PROJECT, { ...filters, sourceId: "old-source" }),
  );
  assert.ok((await onTraceStore((ch) => countRuntimeEventsCh(ch, PROJECT, WINDOW))) > 0);
  const byId = await onTraceStore((ch) => getRuntimeEventCh(ch, db, PROJECT, id(1)));
  assert.equal(byId?.toolId, "lookup_order");
  const byEventId = await onTraceStore((ch) => getRuntimeEventCh(ch, db, PROJECT, "evt-search"));
  assert.equal(byEventId?.query, "refund policy");
  const drops = await onTraceStore((ch) => summarizeRuntimeEventClientDropsCh(ch, PROJECT, WINDOW));
  assert.equal(drops.length, 2);
  assert.equal(await onTraceStore((ch) => sumRuntimeEventClientDropsCh(ch, PROJECT, WINDOW)), 12);
  const facets = await onTraceStore((ch) =>
    listRuntimeEventFacetsCh(ch, db, PROJECT, { now: NOW }),
  );
  assert.ok(facets.types.length > 2);
  const counts = await onTraceStore((ch) =>
    countRuntimeEventsByTypeAndSubjectCh(ch, PROJECT, WINDOW),
  );
  assert.ok(counts.some((row) => row.subject === null));
});

test("the catalog's skill runs and the tools telemetry declared", async () => {
  const runs = await onTraceStore((ch) => listSkillRunCountsCh(ch, PROJECT));
  assert.deepEqual(
    runs.map((row) => [row.skillId, row.runs]),
    [["used", 2]],
  );
  const declared = await onTraceStore((ch) =>
    listTelemetryDeclaredToolsCh(ch, PROJECT, { now: NOW }),
  );
  assert.deepEqual(
    declared.map((row) => [row.name, row.modelCalls]),
    [
      ["lookup_order", 2],
      ["refund", 1],
    ],
  );
});

async function dispatch(
  operations: McpOperation[],
  id: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  const result = await dispatchOperation(id, params, {
    contentOptIn: async () => true,
    registry: buildRegistry(operations),
    auth,
    logger: quiet,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function id(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

/**
 * SDK tool calls (one an error, one without a duration), an OTel tool call, gateway and upstream
 * errors, searches with hits (a skill searched and never invoked, one invoked), drop reports of two
 * reasons, an event of a dormant source, model calls with their declared tools, and an end user.
 */
async function seed(): Promise<void> {
  type Row = {
    type: string;
    at: string;
    source?: string;
    tool?: string;
    skill?: string;
    took?: number;
    error?: string;
    query?: string;
    user?: string;
    eventId?: string;
    sourceId?: string;
    payload?: string;
    cost?: string;
  };
  const rows: Row[] = [
    {
      type: "invoke_end",
      at: "2026-11-05T10:00:00Z",
      tool: "lookup_order",
      took: 200,
      user: "u1",
      sourceId: "src",
      cost: "0.0125",
    },
    {
      type: "invoke_end",
      at: "2026-11-05T10:01:00Z",
      tool: "lookup_order",
      took: 400,
      sourceId: "src",
    },
    {
      type: "invoke_error",
      at: "2026-11-05T10:02:00Z",
      tool: "lookup_order",
      took: 601,
      error: "boom",
      sourceId: "src",
    },
    { type: "invoke_end", at: "2026-11-05T10:03:00Z", tool: "refund", sourceId: "src" },
    { type: "invoke_end", at: "2026-11-04T10:03:00Z", tool: "refund", took: 30, source: "otlp" },
    { type: "gateway_error", at: "2026-11-04T09:00:00Z", tool: "lookup_order", user: "u1" },
    { type: "upstream_error", at: "2026-11-04T09:01:00Z", tool: "refund" },
    {
      type: "search",
      at: "2026-11-05T09:00:00Z",
      query: "refund policy",
      eventId: "evt-search",
      user: "u1",
      sourceId: "src",
    },
    { type: "skill_search", at: "2026-11-05T09:05:00Z", query: "refund policy", sourceId: "src" },
    { type: "gateway_search", at: "2026-11-05T09:06:00Z", query: "order status" },
    { type: "skill_invoke", at: "2026-11-05T09:10:00Z", skill: "used", sourceId: "src" },
    { type: "skill_invoke", at: "2026-11-05T09:20:00.123456Z", skill: "used", user: "u2" },
    {
      type: "events_dropped",
      at: "2026-11-05T08:00:00Z",
      sourceId: "src",
      payload: '{"reason": "queue_full", "dropped_count": 5}',
    },
    {
      type: "events_dropped",
      at: "2026-11-05T08:10:00Z",
      sourceId: "src",
      payload: '{"reason": "queue_full", "dropped_count": "4"}',
    },
    {
      type: "events_dropped",
      at: "2026-11-05T08:20:00Z",
      payload: '{"reason": null, "dropped_count": 3}',
    },
    { type: "invoke_end", at: "2026-11-05T07:00:00Z", tool: "old_tool", sourceId: "old-source" },
    {
      type: "otlp_model_call",
      at: "2026-11-05T06:00:00Z",
      source: "otlp",
      payload: '{"menu": ["lookup_order", "refund"]}',
    },
    {
      type: "otlp_model_call",
      at: "2026-11-05T06:30:00Z",
      source: "otlp",
      payload: '{"menu": ["lookup_order"]}',
    },
    {
      type: "otlp_model_call",
      at: "2026-11-05T06:40:00Z",
      source: "otlp",
      payload: '{"menu": "none"}',
    },
  ];
  const hits: Record<
    number,
    { rank: number; targetType: string; targetId: string; score: number }[]
  > = {
    8: [
      { rank: 0, targetType: "skill", targetId: "never_used", score: 0.5 },
      { rank: 1, targetType: "skill", targetId: "used", score: 0.5 },
    ],
    9: [{ rank: 0, targetType: "skill", targetId: "never_used", score: 0.5 }],
  };
  await seedTraceEvents(
    rows.map((row, i) => ({
      id: id(i + 1),
      projectId: PROJECT,
      type: row.type,
      occurredAt: new Date(row.at),
      receivedAt: new Date(row.at),
      ingestSource: row.source ?? "runtime",
      clientEventId: `c-${i}`,
      toolId: row.tool ?? null,
      skillId: row.skill ?? null,
      tookMs: row.took ?? null,
      errorMessage: row.error ?? null,
      query: row.query ?? null,
      endUserId: row.user ?? null,
      eventId: row.eventId ?? null,
      sourceId: row.sourceId ?? null,
      costUsd: row.cost ?? null,
      payload: row.payload ? (JSON.parse(row.payload) as Record<string, unknown>) : {},
      hits: hits[i + 1] ?? [],
    })),
  );
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Main', 'main');
    insert into runtime_event_sources (project_id, source_id, last_seen_at) values
      ('${PROJECT}', 'src', '2026-11-05T10:00:00Z'), ('${PROJECT}', 'old-source', '2026-09-01T00:00:00Z');
  `);
}
