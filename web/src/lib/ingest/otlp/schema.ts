import { sql } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { CategorySplits, ToolsByName } from "@/lib/ingest/categorize";
import type { CloudEvent } from "@/lib/ingest/cloud-schema";
import type { ContextSource } from "@/lib/ingest/context";
import type { StoredSpanEvent, StoredSpanLink } from "@/lib/ingest/otlp/span-events";
import { projects } from "@/lib/platform/projects/schema";

/** Raw telemetry the OTLP and legacy event routes write. Owned fragment of the upstream schema (ADR-0004). */

/**
 * Raw agent events (the landing zone). One row per LLM call the SDK sends —
 * a typed header (provider/model/usage) for cheap querying plus the verbatim
 * `payload` so metrics can be re-derived when the categorizer improves. The
 * dashboard does NOT read this table; it reads the derived `event_metrics`.
 */
export const events = pgTable(
  "events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // When we received it vs. when the run actually happened (the event `ts`).
    // Derived metrics group on the event time — occurred_at, falling back to
    // received_at when absent (see events_project_event_time_idx).
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    // Resolved provider/model + normalized usage, lifted out of the payload for
    // indexable queries and cost (input_tokens minus cached at the discounted rate).
    provider: text("provider"),
    model: text("model"),
    stream: boolean("stream"),
    finishReason: text("finish_reason"),
    latencyMs: integer("latency_ms"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    cachedTokens: integer("cached_tokens"),
    // Prompt tokens written to the cache (`gen_ai.usage.cache_creation.input_tokens`). Null:
    // the call did not report it (RP-1795), never "no write".
    cacheWriteTokens: integer("cache_write_tokens"),
    reasoningTokens: integer("reasoning_tokens"),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }),
    // The full, unmodified agent event (messages, tools, params, …). The raw
    // material the categorizer re-runs against. Nullable only so the reshape can add
    // it to a populated table without wiping history — every new ingest sets it, and
    // older rows (no raw payload) stay as inert, uncategorizable history.
    payload: jsonb("payload").$type<CloudEvent>(),
    // sha256 of provider+model+ts+messages — dedup key for best-effort retries.
    // Nullable for the same back-compat reason (Postgres treats NULLs as distinct,
    // so the unique index below never collides on legacy rows).
    dedupeHash: text("dedupe_hash"),
    // Which categorizer version produced this row's metrics (drives backfill).
    categorizerVersion: integer("categorizer_version"),
    // The OpenTelemetry trace and span the event came from, when it came from
    // OTLP: joins a captured reply to its turn (`otlp:<trace id>`) exactly.
    // Null for SDK events and rows written before these columns existed.
    traceId: text("trace_id"),
    spanId: text("span_id"),
  },
  (t) => [
    index("events_project_trace_idx")
      .on(t.projectId, t.traceId)
      .where(sql`${t.traceId} is not null`),
    // Ordering/backfill scan on event time.
    index("events_project_event_time_idx").on(
      t.projectId,
      sql`coalesce(${t.occurredAt}, ${t.receivedAt})`,
    ),
    // Idempotent ingest: ON CONFLICT (project_id, dedupe_hash) DO NOTHING.
    uniqueIndex("events_project_dedupe_idx").on(t.projectId, t.dedupeHash),
  ],
);

/**
 * Derived per-event dashboard metrics (the silver table). Exactly one row
 * per `events` row, computed by `categorize()` at ingest. The dashboard's daily
 * aggregates scan THIS table, so the heavy raw payload never touches the hot path.
 * On a categorizer upgrade the backfill recomputes these rows from `events.payload`.
 */
export const eventMetrics = pgTable(
  "event_metrics",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // occurred_at ?? received_at, denormalized so the dashboard groups on one column.
    eventTime: timestamp("event_time", { withTimezone: true }).notNull(),
    // Input tokens per source; sums to input_tokens. Same 5 keys as CONTEXT_SOURCES.
    tokensByCategory: jsonb("tokens_by_category").$type<Record<ContextSource, number>>().notNull(),
    // The two sub-splits: history cached/uncached and tools used/unused.
    splits: jsonb("splits").$type<CategorySplits>().notNull(),
    // Per-tool calls + token footprint (keyed by tool name) — feeds the Tools tab.
    toolsByName: jsonb("tools_by_name").$type<ToolsByName>().notNull().default({}),
    toolsTotalCount: integer("tools_total_count").notNull().default(0),
    toolsUsedCount: integer("tools_used_count").notNull().default(0),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }),
    latencyMs: integer("latency_ms"),
    categorizerVersion: integer("categorizer_version").notNull(),
  },
  (t) => [
    // The dashboard's range scan + grouping on event time.
    index("event_metrics_project_time_idx").on(t.projectId, t.eventTime),
    // 1:1 with events — also the upsert target for the backfill.
    uniqueIndex("event_metrics_event_id_idx").on(t.eventId),
  ],
);

/**
 * Raw OpenTelemetry spans retained for trace browsing and experiment analysis.
 *
 * The primary key is deterministic (uuidv8 of project + trace/span ids), so
 * retried OTLP exports collide cleanly. Frequently filtered attributes are
 * promoted; `attributes` keeps a bounded, content-stripped namespace allowlist.
 */
/** A row of the ClickHouse table `spans`, in the shape of the dropped Postgres table (ADR-0025). */
export type OtelSpan = {
  id: string;
  projectId: string;
  receivedAt: Date;
  traceId: string;
  spanId: string;
  eventId: string | null;
  sourceId: string | null;
  parentSpanId: string | null;
  name: string;
  kind: number;
  spanClass: string;
  startedAt: Date;
  endedAt: Date;
  durationMs: number;
  statusCode: number;
  /** The OTLP span status message; null for rows written before it was stored. */
  statusMessage?: string | null;
  serviceName: string | null;
  scopeName: string | null;
  operationName: string | null;
  providerName: string | null;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  reasoningTokens: number | null;
  costUsd: string | null;
  ttftMs: number | null;
  searchOrigin: string | null;
  searchTarget: string | null;
  searchQuery: string | null;
  searchTopK: number | null;
  searchHitCount: number | null;
  experimentName: string | null;
  experimentArm: string | null;
  experimentRole: string | null;
  experimentAttrs: Record<string, unknown>;
  attributes: Record<string, unknown>;
  attrsTruncated: boolean;
  agentKey: string | null;
  agentSource: string | null;
  callerAgentKey: string | null;
  mcpServer: string | null;
  mcpServerSource: string | null;
  mcpRole: string | null;
  mcpSessionId: string | null;
  mcpClient: string | null;
  sessionId: string | null;
  sessionKeyRank: number | null;
  endUserId: string | null;
  events: StoredSpanEvent[] | null;
  links: StoredSpanLink[] | null;
  properties: Record<string, string> | null;
};

export type NewOtelSpan = {
  id: string;
  projectId: string;
  receivedAt?: Date;
  traceId: string;
  spanId: string;
  eventId?: string | null;
  sourceId?: string | null;
  parentSpanId?: string | null;
  name: string;
  kind: number;
  spanClass: string;
  startedAt: Date;
  endedAt: Date;
  durationMs: number;
  statusCode: number;
  statusMessage?: string | null;
  serviceName?: string | null;
  scopeName?: string | null;
  operationName?: string | null;
  providerName?: string | null;
  model?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cachedTokens?: number | null;
  reasoningTokens?: number | null;
  costUsd?: string | null;
  ttftMs?: number | null;
  searchOrigin?: string | null;
  searchTarget?: string | null;
  searchQuery?: string | null;
  searchTopK?: number | null;
  searchHitCount?: number | null;
  experimentName?: string | null;
  experimentArm?: string | null;
  experimentRole?: string | null;
  experimentAttrs?: Record<string, unknown>;
  attributes: Record<string, unknown>;
  attrsTruncated?: boolean;
  agentKey?: string | null;
  agentSource?: string | null;
  callerAgentKey?: string | null;
  mcpServer?: string | null;
  mcpServerSource?: string | null;
  mcpRole?: string | null;
  mcpSessionId?: string | null;
  mcpClient?: string | null;
  sessionId?: string | null;
  sessionKeyRank?: number | null;
  endUserId?: string | null;
  events?: StoredSpanEvent[] | null;
  links?: StoredSpanLink[] | null;
  properties?: Record<string, string> | null;
};

/**
 * Filtered OpenTelemetry log events retained for experiment lifecycle analysis.
 *
 * Deterministic ids make exporter retries idempotent. Frequently queried
 * experiment fields are promoted while bounded attributes retain the remaining
 * structured event data.
 */
/** A row of the ClickHouse table `logs`, in the shape of the dropped Postgres table (ADR-0025). */
export type OtelLog = {
  id: string;
  projectId: string;
  receivedAt: Date;
  occurredAt: Date;
  eventName: string;
  eventId: string | null;
  sourceId: string | null;
  ingestSource: string | null;
  traceId: string | null;
  spanId: string | null;
  severityNumber: number;
  serviceName: string | null;
  scopeName: string | null;
  body: unknown | null;
  experimentName: string | null;
  experimentArm: string | null;
  experimentRole: string | null;
  experimentSelectionId: string | null;
  experimentAttrs: Record<string, unknown>;
  attributes: Record<string, unknown>;
  attrsTruncated: boolean;
};

export type NewOtelLog = {
  id: string;
  projectId: string;
  receivedAt?: Date;
  occurredAt: Date;
  eventName: string;
  eventId?: string | null;
  sourceId?: string | null;
  ingestSource?: string | null;
  traceId?: string | null;
  spanId?: string | null;
  severityNumber?: number;
  serviceName?: string | null;
  scopeName?: string | null;
  body?: unknown | null;
  experimentName?: string | null;
  experimentArm?: string | null;
  experimentRole?: string | null;
  experimentSelectionId?: string | null;
  experimentAttrs?: Record<string, unknown>;
  attributes: Record<string, unknown>;
  attrsTruncated?: boolean;
};

export type Event = typeof events.$inferSelect;
export type NewEvent = typeof events.$inferInsert;
export type EventMetricRow = typeof eventMetrics.$inferSelect;
export type NewEventMetric = typeof eventMetrics.$inferInsert;

/**
 * The rows upstream's `scripts/backfill-tool-counts.ts --apply` changed, as they were before,
 * keyed by run id, so `--rollback <runId>` restores them exactly. One row per (run, event):
 * `event_row` and `metric_row` are `to_jsonb` of the `events` and `event_metrics` rows, and
 * `jsonb_populate_record` restores them. `action` is `update` (payload and metrics recomputed)
 * or `delete` (an agent wrapper event that the agent-span dedupe does not count as a model call).
 *
 * The script is an upstream operations tool and is not part of this edition; the table is, so the
 * schema matches the production database it migrates from (upstream migration `0087`).
 */
export const toolCountBackfillBackups = pgTable(
  "tool_count_backfill_backups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: text("run_id").notNull(),
    // No FK: a `delete` backup outlives its event row, so rollback can restore it.
    eventId: uuid("event_id").notNull(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    action: text("action").$type<"update" | "delete">().notNull(),
    eventRow: jsonb("event_row").$type<Record<string, unknown>>().notNull(),
    metricRow: jsonb("metric_row").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    restoredAt: timestamp("restored_at", { withTimezone: true }),
  },
  (t) => [
    // One backup per event per run: re-running a run id never overwrites the original values.
    uniqueIndex("tool_count_backfill_backups_run_event_idx").on(t.runId, t.eventId),
  ],
);
