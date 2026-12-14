import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { listSkillRunCounts } from "@/lib/ingest/catalogs/queries";
import { listTelemetryDeclaredTools } from "@/lib/ingest/catalogs/telemetry-declared-tools";
import {
  countRuntimeEvents,
  getRuntimeEvent,
  listRuntimeEventFacets,
  listRuntimeEvents,
  type RuntimeEventsDb,
  summarizeRuntimeEventClientDrops,
  sumRuntimeEventClientDrops,
} from "@/lib/ingest/runtime-events/queries";
import {
  countRuntimeEventsByTypeAndSubject,
  listToolCallStats,
} from "@/lib/ingest/runtime-events/tool-call-stats";
import {
  listSearchQueriesForSkillHit,
  listSkillsSearchedButNeverInvoked,
  listTopErroringTools,
  listTopSearchQueries,
} from "@/lib/ingest/trace-events/queries";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { joinsOperations } from "@/lib/mcp/operations/joins";
import { toolCallOperations } from "@/lib/mcp/operations/tool-calls";
import { buildRegistry, type McpOperation } from "@/lib/mcp/registry";
import { telemetryReadStore, withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import { CLICKHOUSE_SKIP, setClickHouseForWrites } from "@/lib/platform/clickhouse/test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { backfillToClickHouse } from "@/lib/synthesis/rql/tests/clickhouse-backfill-fixture";
import {
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import {
  countRuntimeEventsByTypeAndSubjectCh,
  countRuntimeEventsCh,
  getRuntimeEventCh,
  listRuntimeEventFacetsCh,
  listRuntimeEventsCh,
  listSearchQueriesForSkillHitCh,
  listSkillRunCountsCh,
  listSkillsSearchedButNeverInvokedCh,
  listTelemetryDeclaredToolsCh,
  listToolCallStatsCh,
  listTopErroringToolsCh,
  listTopSearchQueriesCh,
  onTraceStore,
  summarizeRuntimeEventClientDropsCh,
  sumRuntimeEventClientDropsCh,
} from "./trace-events-clickhouse";

/**
 * The MCP operations read their trace events from ClickHouse as from Postgres (RTL-2268): each
 * ClickHouse read gives what its Postgres read gives, and `get_tool_call_stats`,
 * `get_improvement_signals` and `list_search_queries_for_skill` answer the same from both stores.
 * The events are seeded in Postgres and reach ClickHouse through the backfill. Without
 * `TEST_CLICKHOUSE_URL` it skips.
 */

const skip = CLICKHOUSE_SKIP;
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
let chServer: RqlTestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (skip) return;
  client = await createMigratedPGlite();
  await seed();
  db = drizzle(client, { schema }) as unknown as RuntimeEventsDb;
  chServer = await createRqlTestClickHouse();
  await backfillToClickHouse(chServer, db, [PROJECT], NOW.getTime());
  restore = await setClickHouseForWrites(chServer.telemetry.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await chServer.drop();
  await client.close();
});

const WINDOW = { since: new Date("2026-11-01T00:00:00Z"), until: NOW };
const anyDb = () => db as never;
const OP_WINDOW = { since: "2026-11-01T00:00:00.000Z", until: NOW.toISOString() };

test("get_tool_call_stats", { skip }, async () => {
  const operations = toolCallOperations({
    listToolCallStats: (projectId, filters) =>
      onTraceStore(
        () => listToolCallStats(projectId, filters, db),
        (ch) => listToolCallStatsCh(ch, projectId, filters),
      ),
    now: () => NOW,
  });
  const data = await same("get_tool_call_stats", () =>
    dispatch(operations, "get_tool_call_stats", { ...OP_WINDOW }),
  );
  assert.ok(JSON.stringify(data).includes("lookup_order"));
  await same("get_tool_call_stats one tool", () =>
    dispatch(operations, "get_tool_call_stats", { ...OP_WINDOW, toolId: "refund" }),
  );
});

test("get_improvement_signals and list_search_queries_for_skill", { skip }, async () => {
  const operations = joinsOperations({
    listSkillsSearchedButNeverInvoked: (projectId, opts) =>
      onTraceStore(
        () => listSkillsSearchedButNeverInvoked(projectId, opts, anyDb()),
        (ch) => listSkillsSearchedButNeverInvokedCh(ch, projectId, opts),
      ),
    listTopSearchQueries: (projectId, opts) =>
      onTraceStore(
        () => listTopSearchQueries(projectId, opts, db),
        (ch) => listTopSearchQueriesCh(ch, projectId, opts),
      ),
    listTopErroringTools: (projectId, opts) =>
      onTraceStore(
        () => listTopErroringTools(projectId, opts, anyDb()),
        (ch) => listTopErroringToolsCh(ch, projectId, opts),
      ),
    listSearchQueriesForSkillHit: (projectId, skillId, limit, opts) =>
      onTraceStore(
        () => listSearchQueriesForSkillHit(projectId, skillId, limit, opts, anyDb()),
        (ch) => listSearchQueriesForSkillHitCh(ch, projectId, skillId, limit, opts),
      ),
    listSkills: async () => [],
  });
  const signals = await same("get_improvement_signals", () =>
    dispatch(operations, "get_improvement_signals", { ...OP_WINDOW }),
  );
  const text = JSON.stringify(signals);
  assert.ok(text.includes("never_used") && text.includes("refund policy"));
  assert.ok(text.includes("lookup_order") && !text.includes('"skillName":"used"'));
  await same("get_improvement_signals for a user", () =>
    dispatch(operations, "get_improvement_signals", { ...OP_WINDOW, endUserId: "u1" }),
  );
  const queries = await same("list_search_queries_for_skill", () =>
    dispatch(operations, "list_search_queries_for_skill", { skillName: "never_used" }),
  );
  assert.ok(JSON.stringify(queries).includes("refund policy"));
});

test("the SDK events of Settings › Developer", { skip }, async () => {
  const filters = { ...WINDOW, now: NOW };
  const listed = await same("listRuntimeEvents", () =>
    onTraceStore(
      () => listRuntimeEvents(PROJECT, filters, db),
      (ch) => listRuntimeEventsCh(ch, db, PROJECT, filters),
    ),
  );
  assert.ok(listed.length >= 5);
  assert.ok(!listed.some((row) => row.sourceId === "old-source"));
  await same("listRuntimeEvents of a source", () =>
    onTraceStore(
      () => listRuntimeEvents(PROJECT, { ...filters, sourceId: "old-source" }, db),
      (ch) => listRuntimeEventsCh(ch, db, PROJECT, { ...filters, sourceId: "old-source" }),
    ),
  );
  assert.ok(
    (await same("countRuntimeEvents", () =>
      onTraceStore(
        () => countRuntimeEvents(PROJECT, WINDOW, db),
        (ch) => countRuntimeEventsCh(ch, PROJECT, WINDOW),
      ),
    )) > 0,
  );
  const byId = await same("getRuntimeEvent by id", () =>
    onTraceStore(
      () => getRuntimeEvent(PROJECT, id(1), db),
      (ch) => getRuntimeEventCh(ch, db, PROJECT, id(1)),
    ),
  );
  assert.equal(byId?.toolId, "lookup_order");
  // The source's status depends on today; both read it the same way.
  const byEventId = await same("getRuntimeEvent by event id", () =>
    onTraceStore(
      () => getRuntimeEvent(PROJECT, "evt-search", db),
      (ch) => getRuntimeEventCh(ch, db, PROJECT, "evt-search"),
    ),
  );
  assert.equal(byEventId?.query, "refund policy");
  const drops = await same("summarizeRuntimeEventClientDrops", () =>
    onTraceStore(
      () => summarizeRuntimeEventClientDrops(PROJECT, WINDOW, db),
      (ch) => summarizeRuntimeEventClientDropsCh(ch, PROJECT, WINDOW),
    ),
  );
  assert.equal(drops.length, 2);
  assert.equal(
    await same("sumRuntimeEventClientDrops", () =>
      onTraceStore(
        () => sumRuntimeEventClientDrops(PROJECT, WINDOW, db),
        (ch) => sumRuntimeEventClientDropsCh(ch, PROJECT, WINDOW),
      ),
    ),
    12,
  );
  const facets = await same("listRuntimeEventFacets", () =>
    onTraceStore(
      () => listRuntimeEventFacets(PROJECT, { now: NOW }, db),
      (ch) => listRuntimeEventFacetsCh(ch, db, PROJECT, { now: NOW }),
    ),
  );
  assert.ok(facets.types.length > 2);
  const counts = await same("countRuntimeEventsByTypeAndSubject", () =>
    onTraceStore(
      () => countRuntimeEventsByTypeAndSubject(PROJECT, WINDOW, db),
      (ch) => countRuntimeEventsByTypeAndSubjectCh(ch, PROJECT, WINDOW),
    ),
  );
  assert.ok(counts.some((row) => row.subject === null));
});

test("the catalog's skill runs and the tools telemetry declared", { skip }, async () => {
  const runs = await same("listSkillRunCounts", () =>
    onTraceStore(
      () => listSkillRunCounts(PROJECT, db as never),
      (ch) => listSkillRunCountsCh(ch, PROJECT),
    ),
  );
  assert.deepEqual(
    runs.map((row) => [row.skillId, row.runs]),
    [["used", 2]],
  );
  const declared = await same("listTelemetryDeclaredTools", () =>
    onTraceStore(
      () => listTelemetryDeclaredTools(PROJECT, { now: NOW }, db as never),
      (ch) => listTelemetryDeclaredToolsCh(ch, PROJECT, { now: NOW }),
    ),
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
    registry: buildRegistry(operations),
    auth,
    logger: quiet,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

async function same<T>(label: string, read: () => Promise<T>): Promise<T> {
  const pg = await withTelemetryReads("postgres", read);
  const fromCh = await withTelemetryReads("clickhouse", () => {
    assert.equal(telemetryReadStore(), "clickhouse");
    return read();
  });
  assert.deepEqual(fromCh, pg, label);
  return pg;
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
  const text = (value: string | number | undefined) =>
    value === undefined ? "null" : typeof value === "number" ? String(value) : `'${value}'`;
  const values = rows
    .map(
      (row, i) =>
        `('${id(i + 1)}', '${PROJECT}', '${row.type}', '${row.at}', '${row.at}', '${row.source ?? "runtime"}', 'c-${i}',
          ${text(row.tool)}, ${text(row.skill)}, ${text(row.took)}, ${text(row.error)}, ${text(row.query)},
          ${text(row.user)}, ${text(row.eventId)}, ${text(row.sourceId)}, ${row.cost ?? "null"}, '${row.payload ?? "{}"}')`,
    )
    .join(",\n");
  const hit = (event: number, rank: number, target: string, user: string | null) =>
    `('${PROJECT}', '${id(event)}', ${rank}, 'skill', '${target}', 0.5, ${user ? `'${user}'` : "null"})`;
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Main', 'main');
    insert into runtime_event_sources (project_id, source_id, last_seen_at) values
      ('${PROJECT}', 'src', '2026-11-05T10:00:00Z'), ('${PROJECT}', 'old-source', '2026-09-01T00:00:00Z');
    insert into trace_events (id, project_id, type, occurred_at, received_at, ingest_source, client_event_id,
        tool_id, skill_id, took_ms, error_message, query, end_user_id, event_id, source_id, cost_usd, payload)
      values ${values};
    insert into trace_event_hits (project_id, trace_event_id, rank, target_type, target_id, score, end_user_id) values
      ${hit(8, 0, "never_used", "u1")}, ${hit(8, 1, "used", "u1")}, ${hit(9, 0, "never_used", null)};
  `);
}
