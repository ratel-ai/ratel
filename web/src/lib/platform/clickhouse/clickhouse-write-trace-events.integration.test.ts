import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { emptyRange, removeRange } from "@/ingest-replay";
import {
  findTracesWithModelCalls,
  insertEventsWithMetrics,
  insertOtelSpans,
} from "@/lib/ingest/otlp/queries";
import { handleTracesRequest, type TracesHandlerDeps } from "@/lib/ingest/otlp/route-handler";
import { findRuntimeInvokes } from "@/lib/ingest/otlp/runtime-facts-query";
import {
  KNOWN_TRACE_EVENT_TYPES,
  type ParsedTraceEvent,
  parseTraceEvents,
} from "@/lib/ingest/trace-events/parse";
import { insertTraceEventRejects, insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import {
  handleRuntimeEventsRequest,
  type RuntimeEventsHandlerDeps,
} from "@/lib/ingest/trace-events/route-handler";
import { backfillAgentRuns } from "@/lib/ledger/turns/agent-run-backfill";
import { apiKeyPolicy } from "@/lib/platform/api-keys/policy";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { ApiKey } from "@/lib/platform/projects/schema";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "./test-support";
import { selectRows } from "./write";

/**
 * RTL-2264: every trace event and every search hit, written by consolidation to Postgres (PGlite)
 * and at once to ClickHouse: each kind of event through the path of `POST /api/v1/events` (the
 * runtime source) and through the OTLP bridge, then a consolidation that deletes events (the SDK's
 * own event supersedes the OTLP row) and one that replaces them in place (a runtime event over a
 * legacy row of the same id). The tool calls stay as they were. RTL-2277: the same through the real
 * entry points: the events route, the traces route with the OTLP bridge's own kinds (`agent_run`,
 * `otlp_model_call`, `gateway_search`, tool calls), and the agent-run backfill's redate. Against
 * `TEST_CLICKHOUSE_URL`; without it, nothing runs here.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const P = "11111111-1111-4111-8111-111111111111";
const TS = Date.UTC(2026, 11, 2, 9);
type Db = ReturnType<typeof getDb>;

let ch: TestClickHouse;
let restore: () => Promise<void>;

before(async () => {
  if (CLICKHOUSE_SKIP) return;
  ch = await createTestClickHouse();
  restore = await setClickHouseForWrites(ch.settings);
});

after(async () => {
  if (CLICKHOUSE_SKIP) return;
  await restore();
  await ch.drop();
});

const skip = CLICKHOUSE_SKIP;

/** The fields of each known event type, beside the envelope. */
const FIELDS: Record<(typeof KNOWN_TRACE_EVENT_TYPES)[number], Record<string, unknown>> = {
  search: {
    query: "find docs",
    origin: "agent",
    top_k: 3,
    took_ms: 4,
    hits: [
      { tool_id: "docs", score: 0.9 },
      { tool_id: "web", score: 0.4 },
    ],
  },
  skill_search: { query: "write sql", hits: [{ skill_id: "sql", score: 0.7 }] },
  gateway_search: { query: "q", hits: 5 },
  turn_start: { turn_id: "turn-1", user_message: "hi" },
  skill_invoke: { skill_id: "sql", took_ms: 2 },
  skill_churn: { skill_id: "sql" },
  index_churn: { tool_id: "docs" },
  invoke_start: { tool_id: "docs" },
  invoke_end: { tool_id: "docs", took_ms: 12 },
  invoke_error: { tool_id: "web", took_ms: 30, error: "timeout" },
  gateway_invoke: { tool_id: "docs", took_ms: 3 },
  gateway_error: { tool_id: "docs", error: "denied" },
  upstream_register: { server: "github" },
  upstream_invoke: { server: "github", tool_id: "issues", took_ms: 8 },
  upstream_error: { server: "github", tool_id: "issues", error: "500" },
  auth_refresh: { upstream: "github" },
  auth_needs: { upstream: "github" },
  auth_flow_start: { upstream: "github" },
  auth_flow_end: { upstream: "github" },
  events_dropped: { dropped_count: 3, reason: "overflow" },
  usage_boost: { intent: null, similarity: 0.5, support: 2, promoted: 1 },
  usage_model_mismatch: { built: "a", active: "b", dim_mismatch: true },
  usage_cluster_policy_changed: {
    built_similarity: 0.1,
    built_coverage: 0.2,
    active_similarity: 0.3,
    active_coverage: 0.4,
  },
  usage_ranking_status: { status: "active", reason: "enabled", rev: 1 },
};

/** One event of each known type, one of a type Cloud does not know, and an experiment event. */
function everyKind(prefix: string, ts = TS): Record<string, unknown>[] {
  const known = KNOWN_TRACE_EVENT_TYPES.map((type, n) => ({
    v: 2,
    ts: ts + n,
    session_id: "s",
    source_id: "w",
    trace_id: "t1",
    event_id: `${prefix}-${type}`,
    type,
    ...FIELDS[type],
  }));
  return [
    ...known,
    {
      v: 2,
      ts,
      session_id: "s",
      source_id: "w",
      trace_id: "t1",
      event_id: `${prefix}-new`,
      type: "brand_new",
    },
    {
      v: 2,
      ts,
      session_id: "s",
      source_id: "w",
      trace_id: "t1",
      event_id: `${prefix}-exp`,
      type: "experiment_invocation",
      experiment_id: "x",
      arm: "a",
    },
  ];
}

test("each kind of event, from the SDK and from the OTLP bridge, is in both stores with its hits", {
  skip,
}, async () => {
  const db = await setup();
  await ingest(db, "runtime", everyKind("sdk"));
  await ingest(db, "otlp", everyKind("otel"));
  const events = await assertSame(db);
  // Every type, from each source.
  assert.equal(events, 2 * (KNOWN_TRACE_EVENT_TYPES.length + 2));
  // A search's hits, a skill search's hit, from each source.
  assert.equal(await chCount("trace_event_hits"), 2 * 3);
  // Postgres's tool calls, as before.
  assert.equal(await chCount("tool_calls"), 4);
  await assertToolCallsSame(db);

  // A retried batch lands on the same rows.
  await ingest(db, "runtime", everyKind("sdk"));
  assert.equal(await assertSame(db), events);
});

test("a consolidation that deletes events (superseded OTLP rows) deletes them in ClickHouse, with their hits", {
  skip,
}, async () => {
  const db = await setup();
  // The OTLP bridge's rows first, then the SDK's own events of the same event ids.
  await ingest(db, "otlp", everyKind("e"));
  assert.equal(await chCount("trace_event_hits"), 3);
  await ingest(db, "runtime", everyKind("e", TS + 60_000));
  const events = await assertSame(db);
  assert.equal(events, KNOWN_TRACE_EVENT_TYPES.length + 2);
  const sources = await chRows(
    "SELECT DISTINCT ingest_source AS s FROM trace_events FINAL WHERE project_id = {p:String}",
  );
  assert.deepEqual(sources, [{ s: "runtime" }]);
  assert.equal(await chCount("trace_event_hits"), 3);
  await assertToolCallsSame(db);
});

test("a consolidation that replaces an event in place moves its time, and its hits follow", {
  skip,
}, async () => {
  const db = await setup();
  // A legacy row (no ingest source), then the SDK's event of the same id with a later time.
  await ingest(db, null, everyKind("e"));
  await ingest(db, "runtime", everyKind("e", TS + 86_400_000));
  await assertSame(db);
  const days = await chRows(
    `SELECT DISTINCT toString(toDate(event_time)) AS d FROM trace_event_hits FINAL
      WHERE project_id = {p:String}`,
  );
  assert.deepEqual(days, [{ d: "2026-12-03" }]);
  await assertToolCallsSame(db);
});

test("a replay that removes events removes them in ClickHouse, with their hits and tool calls", {
  skip,
}, async () => {
  const db = await setup();
  await ingest(db, "runtime", everyKind("sdk"));
  await ingest(db, "otlp", everyKind("otel"));
  const range = emptyRange();
  // The OTLP rows of trace t1, and two of the SDK's events.
  range.traceIds.set(P, new Set(["t1"]));
  const ids = await selectRows<{ id: string }>(
    db,
    sql`select id::text as id from trace_events where ingest_source = 'runtime'
      and type in ('search', 'invoke_end')`,
  );
  range.eventIds.set(P, new Set(ids.map((row) => row.id)));
  await removeRange(db as never, range);
  assert.equal(await assertSame(db), KNOWN_TRACE_EVENT_TYPES.length + 2 - 2);
  assert.equal(await chCount("trace_event_hits"), 1);
  await assertToolCallsSame(db);
});

test("with no ClickHouse URL, consolidation writes nothing to ClickHouse", { skip }, async () => {
  const db = await setup();
  const back = await setClickHouseForWrites(ch.settings, null);
  try {
    await ingest(db, "runtime", everyKind("sdk"));
  } finally {
    await back();
  }
  for (const table of ["trace_events", "trace_event_hits", "tool_calls"]) {
    assert.equal(await chCount(table), 0, table);
  }
});

// --- through the real entry points (RTL-2277) ----------------------------------------------------

test("each kind of event POSTed to the events route is in both stores with its hits", {
  skip,
}, async () => {
  const db = await setup();
  const res = await handleRuntimeEventsRequest(
    new Request("http://localhost/api/v1/events", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer rtl_k" },
      body: JSON.stringify({ events: [...everyKind("route"), { type: "not valid" }] }),
    }),
    eventsRouteDeps(db),
  );
  assert.equal(res.status, 202);
  const body = (await res.json()) as { accepted: number; rejected: unknown[] };
  assert.equal(body.accepted, KNOWN_TRACE_EVENT_TYPES.length + 2);
  assert.equal(body.rejected.length, 1);
  assert.equal(await assertSame(db), KNOWN_TRACE_EVENT_TYPES.length + 2);
  assert.equal(await chCount("trace_event_hits"), 3);
  await assertToolCallsSame(db);
});

test("the OTLP bridge's own event kinds, from spans POSTed to the traces route, are in both stores", {
  skip,
}, async () => {
  const db = await setup();
  const res = await handleTracesRequest(
    new Request("http://localhost/api/v1/traces", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer rtl_k" },
      body: JSON.stringify(agentExport()),
    }),
    tracesRouteDeps(db),
  );
  assert.equal(res.status, 202);
  const types = await selectRows<{ type: string }>(
    db,
    sql`select distinct type from trace_events where project_id = ${P}::uuid order by type`,
  );
  for (const type of ["agent_run", "gateway_search", "invoke_end", "invoke_error"]) {
    assert.ok(
      types.some((row) => row.type === type),
      `${type} derived: ${JSON.stringify(types)}`,
    );
  }
  assert.ok(
    types.some((row) => row.type === "otlp_model_call"),
    `otlp_model_call derived: ${JSON.stringify(types)}`,
  );
  await assertSame(db);
  await assertToolCallsSame(db);
  assert.equal(await chCount("tool_calls"), 2);

  // The same export again: a retry lands on the same rows.
  const again = await handleTracesRequest(
    new Request("http://localhost/api/v1/traces", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer rtl_k" },
      body: JSON.stringify(agentExport()),
    }),
    tracesRouteDeps(db),
  );
  assert.equal(again.status, 202);
  await assertSame(db);
});

test("the agent-run backfill's redate of a run a build passed reaches ClickHouse", {
  skip,
}, async () => {
  const db = await setup();
  const res = await handleTracesRequest(
    new Request("http://localhost/api/v1/traces", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer rtl_k" },
      body: JSON.stringify(agentExport()),
    }),
    tracesRouteDeps(db),
  );
  assert.equal(res.status, 202);
  await assertSame(db);
  const before = await selectRows<{ at: string }>(
    db,
    sql`select received_at::text as at from trace_events where type = 'agent_run'`,
  );
  // A build moved its cursor past the run without a turn for it: the backfill dates it again.
  await db.execute(
    sql`update projects set trace_turns_built_through = clock_timestamp() where id = ${P}::uuid`,
  );
  const result = await backfillAgentRuns(
    db,
    { projectId: P, apply: true, pauseMs: 0 },
    { redaction: { enabled: async () => false, spans: async () => {} }, sleep: async () => {} },
  );
  assert.equal(result.redated, 1);
  const afterRedate = await selectRows<{ at: string }>(
    db,
    sql`select received_at::text as at from trace_events where type = 'agent_run'`,
  );
  assert.notDeepEqual(afterRedate, before, "the run has a new receipt time");
  await assertSame(db);
});

function eventsRouteDeps(db: Db): RuntimeEventsHandlerDeps {
  return {
    scope: "ingest:events",
    resolveProjectFromBearer: async () => ({
      ok: true as const,
      projectId: P,
      apiKeyId: "key-1",
      policy: apiKeyPolicy(["*"]),
      rateLimitPerMinute: null,
    }),
    getOrganizationByProjectId: async () => null,
    insertTraceEvents: (projectId, events, _db, options) =>
      insertTraceEvents(projectId, events, db as never, options),
    insertTraceEventRejects: (projectId, rejects) =>
      insertTraceEventRejects(projectId, rejects, db as never),
    rateLimiter: { consume: () => ({ allowed: true }) } as never,
    traceTurns: { enqueueBuild: async () => null, scheduleProjectDrain: () => {} },
    logError: (message, error) => assert.fail(`${message}: ${String(error)}`),
    reportServerException: () => {},
  };
}

const ROUTE_KEY: ApiKey = {
  id: "key-1",
  projectId: P,
  name: "test",
  keyHash: "hash",
  keyPrefix: "rtl_abc",
  createdAt: new Date(),
  lastUsedAt: new Date(),
  revokedAt: null,
  expiresAt: null,
  scopes: ["*"],
  rateLimitPerMinute: null,
};

function tracesRouteDeps(db: Db): TracesHandlerDeps {
  return {
    scope: "ingest:traces",
    isDbConfigured: () => true,
    hashApiKey: (key) => `hashed:${key}`,
    findActiveApiKeyByHash: async () => ROUTE_KEY,
    touchApiKey: async () => {},
    insertEventsWithMetrics: (projectId, rows) => insertEventsWithMetrics(projectId, rows, db),
    insertTraceEvents: (projectId, events, _db, options) =>
      insertTraceEvents(projectId, events, db as never, options),
    insertOtelSpans: (projectId, rows) => insertOtelSpans(projectId, rows, db),
    findRuntimeInvokes: (projectId, probe) => findRuntimeInvokes(projectId, probe, db),
    shouldSampleRejection: () => true,
    logError: (message, error) => assert.fail(`${message}: ${String(error)}`),
    logWarn: () => {},
    traceTurns: { enqueueBuild: async () => null, scheduleProjectDrain: () => {} },
    agentSpanDedupe: {
      findTracesWithModelCalls: (projectId, traceIds) =>
        findTracesWithModelCalls(projectId, traceIds, db),
    },
  };
}

type Attr = { key: string; value: { stringValue?: string; intValue?: string } };
const str = (key: string, value: string): Attr => ({ key, value: { stringValue: value } });
const int = (key: string, value: number): Attr => ({ key, value: { intValue: String(value) } });

/**
 * One agent run as an OTel exporter sends it: the root `invoke_agent` span (an `agent_run` row), a
 * chat span that calls `search_capabilities` (an `otlp_model_call` row and a `gateway_search`
 * row), a tool call that ends well (`invoke_end`) and one that fails (`invoke_error`).
 */
function agentExport(): Record<string, unknown> {
  const traceId = "d".repeat(32);
  const ns = (ms: number) => `${TS + ms}000000`;
  const root = "1".repeat(16);
  const span = (
    spanId: string,
    name: string,
    from: number,
    to: number,
    attributes: Attr[],
    extra: Record<string, unknown> = {},
  ) => ({
    traceId,
    spanId,
    ...(spanId === root ? {} : { parentSpanId: root }),
    name,
    kind: 1,
    startTimeUnixNano: ns(from),
    endTimeUnixNano: ns(to),
    attributes,
    status: {},
    ...extra,
  });
  const outputMessages = JSON.stringify([
    {
      role: "assistant",
      parts: [
        {
          type: "tool_call",
          id: "c1",
          name: "search_capabilities",
          arguments: { query: "refund an order" },
        },
      ],
    },
  ]);
  return {
    resourceSpans: [
      {
        resource: { attributes: [str("service.name", "support-agent")] },
        scopeSpans: [
          {
            scope: { name: "support-agent" },
            spans: [
              span(root, "invoke_agent helper", 0, 900, [
                str("gen_ai.operation.name", "invoke_agent"),
                str("gen_ai.agent.name", "helper"),
                str("gen_ai.conversation.id", "conv-1"),
              ]),
              span(
                "2".repeat(16),
                "chat claude-sonnet-5",
                10,
                200,
                [
                  str("gen_ai.operation.name", "chat"),
                  str("gen_ai.provider.name", "anthropic"),
                  str("gen_ai.request.model", "claude-sonnet-5"),
                  int("gen_ai.usage.input_tokens", 100),
                  int("gen_ai.usage.output_tokens", 20),
                  str(
                    "gen_ai.input.messages",
                    JSON.stringify([
                      { role: "user", parts: [{ type: "text", content: "refund my order" }] },
                    ]),
                  ),
                  str("gen_ai.output.messages", outputMessages),
                ],
                { kind: 3 },
              ),
              span("3".repeat(16), "execute_tool find_order", 300, 400, [
                str("gen_ai.operation.name", "execute_tool"),
                str("gen_ai.tool.name", "find_order"),
                str("gen_ai.conversation.id", "conv-1"),
              ]),
              span(
                "4".repeat(16),
                "execute_tool refund",
                500,
                800,
                [
                  str("gen_ai.operation.name", "execute_tool"),
                  str("gen_ai.tool.name", "refund"),
                  str("gen_ai.conversation.id", "conv-1"),
                ],
                { status: { code: 2, message: "card declined" } },
              ),
            ],
          },
        ],
      },
    ],
  };
}

/** The rows of both tables, compared on every column; returns how many events. */
async function assertSame(db: Db): Promise<number> {
  const pgEvents = await selectRows<Record<string, unknown>>(
    db,
    sql`select id::text as id, type, schema_version::text as schema_version, session_id,
        ${pgTime(sql`occurred_at`)} as occurred_at, ${pgTime(sql`received_at`)} as received_at,
        ${pgTime(sql`coalesce(occurred_at, received_at)`)} as event_time, ingest_source,
        client_event_id, event_id, source_id, invocation_id, trace_id, span_id, turn_id, tool_id,
        skill_id, query, origin, took_ms::text as took_ms, error_message, top_k::text as top_k,
        hit_count::text as hit_count, server, search_id, correlation_id, catalog_version, harness,
        end_user_id, environment, input_tokens::text as input_tokens,
        output_tokens::text as output_tokens, cost_usd::float8::text as cost_usd,
        payload::text as payload
      from trace_events where project_id = ${P}::uuid order by id`,
  );
  const chEvents = await chRows(
    `SELECT id, type, toString(schema_version) AS schema_version, session_id,
        toString(occurred_at) AS occurred_at, toString(received_at) AS received_at,
        toString(event_time) AS event_time, ingest_source, client_event_id, event_id, source_id,
        invocation_id, trace_id, span_id, turn_id, tool_id, skill_id, query, origin,
        toString(took_ms) AS took_ms, error_message, toString(top_k) AS top_k,
        toString(hit_count) AS hit_count, server, search_id, correlation_id, catalog_version,
        harness, end_user_id, environment, toString(input_tokens) AS input_tokens,
        toString(output_tokens) AS output_tokens, toString(toFloat64(cost_usd)) AS cost_usd, payload
      FROM trace_events FINAL WHERE project_id = {p:String} ORDER BY id`,
  );
  assert.deepEqual(chEvents, pgEvents, "trace_events: ClickHouse holds the rows of Postgres");

  const pgHits = await selectRows<Record<string, unknown>>(
    db,
    sql`select h.trace_event_id::text as trace_event_id, h.rank::text as rank, h.id::text as id,
        h.target_type, h.target_id, h.score::text as score, h.end_user_id,
        ${pgTime(sql`coalesce(e.occurred_at, e.received_at)`)} as event_time,
        ${pgTime(sql`e.received_at`)} as received_at, e.ingest_source
      from trace_event_hits h join trace_events e on e.id = h.trace_event_id
      where h.project_id = ${P}::uuid order by h.trace_event_id, h.rank`,
  );
  const chHits = await chRows(
    `SELECT trace_event_id, toString(rank) AS rank, id, target_type, target_id,
        toString(score) AS score, end_user_id, toString(event_time) AS event_time,
        toString(received_at) AS received_at, ingest_source
      FROM trace_event_hits FINAL WHERE project_id = {p:String} ORDER BY trace_event_id, rank`,
  );
  assert.deepEqual(chHits, pgHits, "trace_event_hits: ClickHouse holds the rows of Postgres");
  return pgEvents.length;
}

/** `tool_calls` as the RQL view gives it from Postgres. */
async function assertToolCallsSame(db: Db): Promise<void> {
  const pg = await selectRows<Record<string, unknown>>(
    db,
    sql`select id::text as id, tool_id as tool,
        case type when 'invoke_error' then 'error' else 'ok' end as status,
        case when ingest_source = 'runtime' then 'sdk' else 'otlp' end as source,
        ${pgTime(sql`coalesce(occurred_at, received_at)`)} as occurred_at
      from trace_events where project_id = ${P}::uuid and type in ('invoke_end', 'invoke_error')
        and tool_id is not null order by id`,
  );
  const inCh = await chRows(
    `SELECT id, tool, status, source, toString(occurred_at) AS occurred_at
      FROM tool_calls FINAL WHERE project_id = {p:String} ORDER BY id`,
  );
  assert.deepEqual(inCh, pg, "tool_calls: ClickHouse holds the tool calls of Postgres");
}

function pgTime(column: ReturnType<typeof sql>) {
  return sql`to_char((${column}) at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US')`;
}

async function chCount(table: string): Promise<number> {
  const [row] = await chRows(
    `SELECT count() AS n FROM ${table} FINAL WHERE project_id = {p:String}`,
  );
  return Number(row?.n);
}

async function chRows(query: string): Promise<Record<string, unknown>[]> {
  const result = await ch.client.query({ query, query_params: { p: P }, format: "JSONEachRow" });
  return result.json();
}

async function setup(): Promise<Db> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${P}', '${ORG}', 'Agent', 'agent');
  `);
  for (const table of ["trace_events", "trace_event_hits", "tool_calls", "logs"]) {
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  }
  return drizzle(client, { schema }) as unknown as Db;
}

/**
 * Stores events as the write paths do: `runtime` as `POST /api/v1/events`, `otlp` as the OTLP
 * bridge (its own idempotency key; the event id links it to the SDK's), null as a legacy row.
 */
async function ingest(
  db: Db,
  source: "runtime" | "otlp" | null,
  events: Record<string, unknown>[],
): Promise<void> {
  const { valid, rejected } = parseTraceEvents(events);
  assert.deepEqual(rejected, []);
  const parsed: ParsedTraceEvent[] = valid.map((event) => ({
    ...event,
    ...(source ? { ingestSource: source } : {}),
    ...(source === "otlp" ? { clientEventId: `otlp:${event.clientEventId}` } : {}),
  }));
  await insertTraceEvents(P, parsed, db as never);
}
