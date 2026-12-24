import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";

/**
 * The leftover Postgres trace tables (ADR-0025, decision drop-later). ClickHouse is the only store
 * of the trace data and no code reads or writes these tables, but they stay in the database, empty
 * of new rows, until a later release drops them. The seventh, `trace_scores`, is in
 * `views/scorers/schema.ts`, next to the table its foreign key needs.
 *
 * They are defined here only so that the schema and the migrations agree (`pnpm db:check`):
 * without these definitions drizzle-kit would write their drop into the next migration. Never
 * import this file: `tables.ts` does not export it, and the read and write guards
 * (`platform/clickhouse/*-guard.test.ts`) refuse any read or write of the tables.
 */

// was `otelSpans` in lib/ingest/otlp/schema.ts
export const leftoverOtelSpans = pgTable(
  "otel_spans",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    traceId: text("trace_id").notNull(),
    spanId: text("span_id").notNull(),
    eventId: text("event_id"),
    sourceId: text("source_id"),
    parentSpanId: text("parent_span_id"),
    name: text("name").notNull(),
    kind: integer("kind").notNull(),
    spanClass: text("span_class").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }).notNull(),
    durationMs: doublePrecision("duration_ms").notNull(),
    statusCode: integer("status_code").notNull(),
    serviceName: text("service_name"),
    scopeName: text("scope_name"),
    operationName: text("operation_name"),
    providerName: text("provider_name"),
    model: text("model"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cachedTokens: integer("cached_tokens"),
    reasoningTokens: integer("reasoning_tokens"),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }),
    ttftMs: doublePrecision("ttft_ms"),
    searchOrigin: text("search_origin"),
    searchTarget: text("search_target"),
    searchQuery: text("search_query"),
    searchTopK: integer("search_top_k"),
    searchHitCount: integer("search_hit_count"),
    experimentName: text("experiment_name"),
    experimentArm: text("experiment_arm"),
    experimentRole: text("experiment_role"),
    experimentAttrs: jsonb("experiment_attrs").notNull().default(sql`'{}'::jsonb`),
    attributes: jsonb("attributes").notNull(),
    attrsTruncated: boolean("attrs_truncated").notNull().default(false),
    agentKey: text("agent_key"),
    agentSource: text("agent_source"),
    callerAgentKey: text("caller_agent_key"),
    mcpServer: text("mcp_server"),
    mcpServerSource: text("mcp_server_source"),
    mcpRole: text("mcp_role"),
    mcpSessionId: text("mcp_session_id"),
    mcpClient: text("mcp_client"),
    sessionId: text("session_id"),
    sessionKeyRank: smallint("session_key_rank"),
    endUserId: text("end_user_id"),
    events: jsonb("events"),
    links: jsonb("links"),
    properties: jsonb("properties"),
  },
  (t) => [
    index("otel_spans_project_agent_key_started_idx")
      .on(t.projectId, t.agentKey, t.startedAt)
      .where(sql`${t.agentKey} is not null`),
    index("otel_spans_project_mcp_server_started_idx")
      .on(t.projectId, t.mcpServer, t.startedAt)
      .where(sql`${t.mcpServer} is not null`),
    index("otel_spans_project_errors_started_idx")
      .on(t.projectId, t.startedAt, t.agentKey, t.traceId)
      .where(sql`(${t.statusCode} = 2 or ${t.attributes} ? 'error.type')`),
    index("otel_spans_project_session_started_idx")
      .on(t.projectId, t.sessionId, t.startedAt)
      .where(sql`${t.sessionId} is not null`),
    index("otel_spans_received_at_idx").on(t.receivedAt, t.id),
    index("otel_spans_project_trace_idx").on(t.projectId, t.traceId),
    index("otel_spans_project_event_idx")
      .on(t.projectId, t.eventId)
      .where(sql`${t.eventId} is not null`),
    index("otel_spans_project_started_trace_idx").on(t.projectId, t.startedAt, t.traceId),
    index("otel_spans_project_started_received_idx").on(t.projectId, t.startedAt, t.receivedAt),
    index("otel_spans_project_roots_started_idx")
      .on(t.projectId, t.startedAt)
      .where(sql`${t.parentSpanId} is null`),
    index("otel_spans_project_experiment_started_idx")
      .on(t.projectId, t.experimentName, t.experimentArm, t.startedAt)
      .where(sql`${t.experimentName} is not null`),
    index("otel_spans_project_trace_root_idx").on(
      t.projectId,
      t.traceId,
      sql`(${t.parentSpanId} is null) desc`,
      t.startedAt,
      t.spanId,
    ),
  ],
);

// was `otelLogs` in lib/ingest/otlp/schema.ts
export const leftoverOtelLogs = pgTable(
  "otel_logs",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    eventName: text("event_name").notNull(),
    eventId: text("event_id"),
    sourceId: text("source_id"),
    ingestSource: text("ingest_source"),
    traceId: text("trace_id"),
    spanId: text("span_id"),
    severityNumber: integer("severity_number").notNull().default(0),
    serviceName: text("service_name"),
    scopeName: text("scope_name"),
    body: jsonb("body"),
    experimentName: text("experiment_name"),
    experimentArm: text("experiment_arm"),
    experimentRole: text("experiment_role"),
    experimentSelectionId: text("experiment_selection_id"),
    experimentAttrs: jsonb("experiment_attrs").notNull().default(sql`'{}'::jsonb`),
    attributes: jsonb("attributes").notNull(),
    attrsTruncated: boolean("attrs_truncated").notNull().default(false),
  },
  (t) => [
    index("otel_logs_received_at_idx").on(t.receivedAt, t.id),
    index("otel_logs_project_occurred_idx").on(t.projectId, t.occurredAt, t.id),
    index("otel_logs_project_trace_idx")
      .on(t.projectId, t.traceId)
      .where(sql`${t.traceId} is not null`),
    index("otel_logs_project_event_idx")
      .on(t.projectId, t.eventId)
      .where(sql`${t.eventId} is not null`),
    index("otel_logs_project_event_occurred_idx").on(t.projectId, t.eventName, t.occurredAt),
    index("otel_logs_project_experiment_occurred_idx")
      .on(t.projectId, t.experimentName, t.experimentArm, t.occurredAt)
      .where(sql`${t.experimentName} is not null`),
    index("otel_logs_project_selection_idx")
      .on(t.projectId, t.experimentSelectionId)
      .where(sql`${t.experimentSelectionId} is not null`),
  ],
);

// was `traceEvents` in lib/ingest/trace-events/schema.ts
export const leftoverTraceEvents = pgTable(
  "trace_events",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    schemaVersion: integer("schema_version"),
    sessionId: text("session_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    ingestSource: text("ingest_source"),
    clientEventId: text("client_event_id").notNull(),
    eventId: text("event_id"),
    sourceId: text("source_id"),
    invocationId: text("invocation_id"),
    traceId: text("trace_id"),
    spanId: text("span_id"),
    turnId: text("turn_id"),
    toolId: text("tool_id"),
    skillId: text("skill_id"),
    query: text("query"),
    origin: text("origin"),
    tookMs: integer("took_ms"),
    errorMessage: text("error_message"),
    topK: integer("top_k"),
    hitCount: integer("hit_count"),
    server: text("server"),
    searchId: text("search_id"),
    correlationId: text("correlation_id"),
    catalogVersion: text("catalog_version"),
    harness: text("harness"),
    environment: text("environment"),
    endUserId: text("end_user_id"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }),
    payload: jsonb("payload").notNull(),
  },
  (t) => [
    index("trace_events_project_type_time_idx").on(
      t.projectId,
      t.type,
      sql`coalesce(${t.occurredAt}, ${t.receivedAt})`,
    ),
    index("trace_events_project_type_skill_idx").on(t.projectId, t.type, t.skillId),
    index("trace_events_project_type_tool_idx").on(t.projectId, t.type, t.toolId),
    index("trace_events_project_source_time_idx")
      .on(t.projectId, t.sourceId, t.receivedAt)
      .where(sql`${t.sourceId} is not null`),
    index("trace_events_project_trace_idx")
      .on(t.projectId, t.traceId, t.spanId)
      .where(sql`${t.traceId} is not null`),
    index("trace_events_project_event_idx")
      .on(t.projectId, t.eventId)
      .where(sql`${t.eventId} is not null`),
    index("trace_events_ingest_source_received_idx")
      .on(t.ingestSource, t.receivedAt, t.id)
      .where(sql`${t.ingestSource} is not null`),
    index("trace_events_project_ingest_time_idx").on(
      t.projectId,
      t.ingestSource,
      sql`coalesce(${t.occurredAt}, ${t.receivedAt})`,
    ),
    index("trace_events_project_received_fold_idx")
      .on(t.projectId, t.receivedAt, t.id)
      .where(
        sql`${t.type} in ('search', 'skill_search', 'invoke_start', 'skill_invoke', 'otlp_model_call', 'invoke_end', 'invoke_error')`,
      ),
    index("trace_events_project_user_type_time_idx")
      .on(t.projectId, t.endUserId, t.type, sql`coalesce(${t.occurredAt}, ${t.receivedAt})`)
      .where(sql`${t.endUserId} is not null`),
    index("trace_events_project_received_turn_idx")
      .on(t.projectId, t.receivedAt, t.id)
      .where(
        sql`${t.type} in ('search', 'skill_search', 'gateway_search', 'invoke_start', 'invoke_end', 'invoke_error', 'gateway_invoke', 'gateway_error', 'skill_invoke')`,
      ),
    index("trace_events_project_received_run_turn_idx")
      .on(t.projectId, t.receivedAt, t.id)
      .where(
        sql`${t.type} in ('search', 'skill_search', 'gateway_search', 'invoke_start', 'invoke_end', 'invoke_error', 'gateway_invoke', 'gateway_error', 'skill_invoke', 'agent_run')`,
      ),
  ],
);

// was `traceEventHits` in lib/ingest/trace-events/schema.ts
export const leftoverTraceEventHits = pgTable(
  "trace_event_hits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    traceEventId: uuid("trace_event_id")
      .notNull()
      .references(() => leftoverTraceEvents.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    endUserId: text("end_user_id"),
    rank: integer("rank").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    score: doublePrecision("score"),
  },
  (t) => [
    uniqueIndex("trace_event_hits_event_rank_idx").on(t.traceEventId, t.rank),
    index("trace_event_hits_project_target_idx").on(t.projectId, t.targetType, t.targetId),
  ],
);

// was `otelTraceSummaries` in lib/synthesis/traces/schema.ts
export const leftoverOtelTraceSummaries = pgTable(
  "otel_trace_summaries",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    traceId: text("trace_id").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    durationMs: doublePrecision("duration_ms").notNull(),
    hasError: boolean("has_error").notNull(),
    rootError: boolean("root_error"),
    runFailed: boolean("run_failed"),
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull(),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull(),
    costUsd: numeric("cost_usd", { precision: 18, scale: 6 }).notNull(),
    toolCalls: integer("tool_calls"),
    llmCalls: integer("llm_calls"),
    firstInputTokens: integer("first_input_tokens"),
    idleMs: doublePrecision("idle_ms"),
    maxGapMs: doublePrecision("max_gap_ms"),
    finishReason: text("finish_reason"),
    ttftMs: doublePrecision("ttft_ms"),
    models: text("models").array().notNull().default(sql`'{}'::text[]`),
    tools: text("tools").array().notNull().default(sql`'{}'::text[]`),
    serviceName: text("service_name"),
    environment: text("environment"),
    agents: text("agents").array().notNull().default(sql`'{}'::text[]`),
    mcpServers: text("mcp_servers").array().notNull().default(sql`'{}'::text[]`),
    geoCountry: text("geo_country"),
    geoRegion: text("geo_region"),
    sessionId: text("session_id"),
    endUserId: text("end_user_id"),
    properties: jsonb("properties").notNull().default(sql`'{}'::jsonb`),
    spansMaxReceivedAt: timestamp("spans_max_received_at", {
      withTimezone: true,
    }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.traceId] }),
    index("otel_trace_summaries_project_started_idx").on(t.projectId, t.startedAt),
    index("otel_trace_summaries_project_session_started_idx")
      .on(t.projectId, t.sessionId, t.startedAt)
      .where(sql`${t.sessionId} is not null`),
    index("otel_trace_summaries_project_end_user_started_idx")
      .on(t.projectId, t.endUserId, t.startedAt)
      .where(sql`${t.endUserId} is not null`),
    index("otel_trace_summaries_spans_max_received_idx").on(t.spansMaxReceivedAt),
    index("otel_trace_summaries_project_updated_idx").on(t.projectId, t.updatedAt, t.traceId),
    index("otel_trace_summaries_models_idx").using("gin", t.models),
    index("otel_trace_summaries_tools_idx").using("gin", t.tools),
    index("otel_trace_summaries_agents_idx").using("gin", t.agents),
    index("otel_trace_summaries_mcp_servers_idx").using("gin", t.mcpServers),
    index("otel_trace_summaries_properties_idx").using("gin", t.properties.op("jsonb_path_ops")),
  ],
);

// was `telemetryBackfills` in lib/platform/clickhouse/schema.ts
export const leftoverTelemetryBackfills = pgTable("telemetry_backfills", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  newestDay: date("newest_day", { mode: "string" }).notNull(),
  oldestDay: date("oldest_day", { mode: "string" }).notNull(),
  nextDay: date("next_day", { mode: "string" }),
  rowsCopied: bigint("rows_copied", { mode: "number" }).notNull().default(0),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});
