import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";

/** The trace rollups the drain fills from `otel_spans`. Owned fragment of the upstream schema (ADR-0004). */

/**
 * Per-trace silver rollup over `otel_spans`, the trace-grain analogue of
 * `event_metrics`. Exactly one row per `(project_id, trace_id)`, so
 * the Traces KPI band and volume chart aggregate a table sized by trace count
 * instead of joining every span in the window.
 *
 * Rows are produced by the periodic `refreshTraceSummaries` sweep
 * (`lib/synthesis/traces/summary-refresh.ts`), never on the OTLP ingest path: a trace is
 * fully recomputed whenever any of its spans is newly observed, which makes the
 * sweep idempotent and self-healing. KPIs therefore lag ingestion by up to a
 * sweep interval; the trace list stays live.
 *
 * The representative whose `started_at`/`duration_ms` land here is the
 * **whole-trace** canonical root (`(parent_span_id is null) desc, started_at,
 * span_id`, the rule `selectedTraceRoots` uses), so a summary is
 * window-independent. That diverges from the live earliest-*in-window*-root
 * rollup only for traces straddling a window boundary.
 */
export const otelTraceSummaries = pgTable(
  "otel_trace_summaries",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    traceId: text("trace_id").notNull(),
    // Canonical representative's start: the window filter and UTC-day bucket.
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    // Canonical representative's duration; the latency percentiles read this.
    durationMs: doublePrecision("duration_ms").notNull(),
    // Any span in the trace reported status_code = 2.
    hasError: boolean("has_error").notNull(),
    // AOBS-3: the canonical representative (the root span) reported status_code = 2:
    // the run's own outcome. Null on a row last written before migration 0041.
    rootError: boolean("root_error"),
    // RAT-2130: the run failed by the shared failed-run rule (`runStatusOf`): its root span failed
    // (`rootFailedSql`) or its last step (model or tool call) failed (`lastStepFailedSql`). The Sessions
    // status reads it on a session's last run. Null on a row last written before migration 0126;
    // readers fall back to `root_error`.
    runFailed: boolean("run_failed"),
    // Whole-trace sums. bigint/numeric(18,6) so a long trace can't overflow.
    inputTokens: bigint("input_tokens", { mode: "number" }).notNull(),
    outputTokens: bigint("output_tokens", { mode: "number" }).notNull(),
    costUsd: numeric("cost_usd", { precision: 18, scale: 6 }).notNull(),
    // RP-1803: per-run figures, so the common run questions read a column. Null on a row last
    // written before migration 0120; resetting the sweep cursor fills them.
    // Tool spans (`span_class = 'tool'`).
    toolCalls: integer("tool_calls"),
    // Model calls: `llm_call` spans that carry a model or tokens. A cost-only wrapper that
    // ingest stored as `llm_call` before the anchor fix (RP-1793) does not count.
    llmCalls: integer("llm_calls"),
    // Input tokens of the first model call in time: the run's starting prompt size.
    firstInputTokens: integer("first_input_tokens"),
    // Time in the root's window that no model or tool span covers, and the longest such gap
    // (before the first, between two, or after the last). Null when the run has neither.
    idleMs: doublePrecision("idle_ms"),
    maxGapMs: doublePrecision("max_gap_ms"),
    // RP-1806: why the run's last model call stopped (`gen_ai.response.finish_reasons`), with the
    // providers' aliases made one word: stop, length, tool_call, content_filter, or as sent.
    finishReason: text("finish_reason"),
    // RP-1807: the slowest time to first token of the run's model calls (`otel_spans.ttft_ms`), so
    // one provider stall shows. Null when no call reported one.
    ttftMs: doublePrecision("ttft_ms"),
    // RC-505: what the Sessions and Turns filters match on, so a filtered list
    // never scans spans. Distinct values over the whole trace.
    models: text("models").array().notNull().default(sql`'{}'::text[]`),
    tools: text("tools").array().notNull().default(sql`'{}'::text[]`),
    // The canonical representative's service and deployment environment.
    serviceName: text("service_name"),
    environment: text("environment"),
    // The agents and MCP servers of the trace's spans (RC-790): the distinct
    // `agent_key` and `mcp_server` of `otel_spans`, for the Traces filters.
    agents: text("agents").array().notNull().default(sql`'{}'::text[]`),
    mcpServers: text("mcp_servers").array().notNull().default(sql`'{}'::text[]`),
    // Where the trace came from, as codes: ISO 3166-1 alpha-2, and ISO 3166-2 when known. From the
    // spans ingest marked (`lib/ingest/geo`); no address and no coordinate is ever stored.
    geoCountry: text("geo_country"),
    geoRegion: text("geo_region"),
    // RTL-321: the trace's session and end user, the first non-null `otel_spans`
    // value in canonical order (the root first). Null when no span has one.
    sessionId: text("session_id"),
    endUserId: text("end_user_id"),
    // RTL-395: the trace's value of each indexed trace property (`lib/ingest/properties`),
    // the first span value in canonical order (the root first), as text. A standard property
    // with a column above (user, session, environment, model, service) is never here. ADR-0012.
    properties: jsonb("properties")
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    // Retention key. Span retention prunes by server receipt time, so the
    // summary must expire on the same clock, never on producer `started_at`.
    spansMaxReceivedAt: timestamp("spans_max_received_at", {
      withTimezone: true,
    }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Upsert target for the sweep's full-recompute.
    primaryKey({ columns: [t.projectId, t.traceId] }),
    // The KPI/daily range scan.
    index("otel_trace_summaries_project_started_idx").on(t.projectId, t.startedAt),
    // RTL-321: a session's and an end user's traces in time order.
    index("otel_trace_summaries_project_session_started_idx")
      .on(t.projectId, t.sessionId, t.startedAt)
      .where(sql`${t.sessionId} is not null`),
    index("otel_trace_summaries_project_end_user_started_idx")
      .on(t.projectId, t.endUserId, t.startedAt)
      .where(sql`${t.endUserId} is not null`),
    // The retention sweep's bounded batch.
    index("otel_trace_summaries_spans_max_received_idx").on(t.spansMaxReceivedAt),
    // The scorers' sweep: a project's summaries in the order they were written.
    index("otel_trace_summaries_project_updated_idx").on(t.projectId, t.updatedAt, t.traceId),
    // The model and tool filters (`models && $1`).
    index("otel_trace_summaries_models_idx").using("gin", t.models),
    index("otel_trace_summaries_tools_idx").using("gin", t.tools),
    // The agent and MCP server filters (`agents && $1`).
    index("otel_trace_summaries_agents_idx").using("gin", t.agents),
    index("otel_trace_summaries_mcp_servers_idx").using("gin", t.mcpServers),
    // RTL-395: the one shared index of every project's property values (`properties @> $1`).
    index("otel_trace_summaries_properties_idx").using("gin", t.properties.op("jsonb_path_ops")),
  ],
);

/**
 * Single-row watermark for the `otel_trace_summaries` sweep: the last
 * `otel_spans` position it has folded in, as the `(received_at, id)` cursor that
 * walks `otel_spans_received_at_idx`.
 *
 * Starting at the epoch makes the sweep its own backfill: the same code drains
 * retained history and then tails ingest, so there is no separate backfill path
 * and no activation cutover to order.
 */
export const traceSummaryCursor = pgTable("trace_summary_cursor", {
  // Constant key; the table holds at most one row.
  id: text("id").primaryKey(),
  // A string, not a Date: a Date keeps milliseconds and `received_at` has microseconds.
  receivedAt: timestamp("received_at", { withTimezone: true, mode: "string" }).notNull(),
  // `otel_spans.id`, the received_at tie-break, not a span's OTel span id.
  spanRowId: uuid("span_row_id").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
