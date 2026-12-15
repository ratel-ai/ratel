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
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { projects } from "@/lib/platform/projects/schema";

/** SDK runtime events and what consolidation derives from them. Owned fragment of the upstream schema (ADR-0004). */

/**
 * Granular tool/skill **usage** telemetry: the search ledger beside the coarse
 * per-call OTLP pipeline (`events`/`event_metrics`), mirroring
 * the SDK's own `TraceEvent` union (search / skill_search / skill_invoke /
 * invoke_* / gateway_* / upstream_* / auth_*; see `ratel` core `trace/event.rs`).
 * This is where `search_capabilities` query strings land, the raw material for the
 * search views (top queries, match quality, Agent health); the OTLP trace ingest
 * carries tool *names* only.
 *
 * Direct facts arrive through `POST /api/v1/events` and are consolidated into
 * read models in the ingest transaction. Synthetic OTLP search rows remain a
 * compatibility bridge until each source begins publishing facts; that source's
 * facts era then supersedes the overlapping OTLP derivations.
 *
 * Design is a deliberate **hybrid**, not fully normalized and not pure-jsonb:
 * this one polymorphic table carries a `type` discriminator (the verbatim wire
 * tag), the envelope (`schema_version` / `session_id` / `occurred_at` /
 * `received_at`), an idempotency key (`client_event_id` — SDK-supplied or a
 * Cloud-computed content hash), and **promoted scalar columns** for exactly the
 * fields the hot analytics queries filter/group on (`tool_id`, `skill_id`,
 * `query`, `origin`, `took_ms`, `error_message`, `top_k`, `hit_count`,
 * `server`). A full-fidelity `payload` jsonb keeps everything else losslessly —
 * including whole event kinds not yet promoted to columns — so a newer SDK never
 * needs a synchronized Cloud deploy. The nullable `search_id` / `correlation_id`
 * / `catalog_version` / `harness` / `environment` / `end_user_id` /
 * `input_tokens` / `output_tokens` / `cost_usd` columns are forward-compat
 * placeholders for metrics the SDK doesn't emit yet (see
 * `docs/trace-events-metrics-superset.md`); they're additive today so promoting
 * them later is never a breaking change.
 *
 * `id` is deterministic — a uuid derived from `(project_id, client_event_id)` —
 * so a retried flush lands on the same row and `ON CONFLICT DO NOTHING` makes
 * ingestion idempotent (the content-hash key is an approximation until the SDK
 * sends an explicit event id/seq).
 */
/** A row of the ClickHouse table `trace_events`, in the shape of the dropped Postgres table (ADR-0025). */
export type TraceEvent = {
  id: string;
  projectId: string;
  type: string;
  schemaVersion: number | null;
  sessionId: string | null;
  occurredAt: Date | null;
  receivedAt: Date;
  ingestSource: string | null;
  clientEventId: string;
  eventId: string | null;
  sourceId: string | null;
  invocationId: string | null;
  traceId: string | null;
  spanId: string | null;
  turnId: string | null;
  toolId: string | null;
  skillId: string | null;
  query: string | null;
  origin: string | null;
  tookMs: number | null;
  errorMessage: string | null;
  topK: number | null;
  hitCount: number | null;
  server: string | null;
  searchId: string | null;
  correlationId: string | null;
  catalogVersion: string | null;
  harness: string | null;
  environment: string | null;
  endUserId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: string | null;
  payload: Record<string, unknown>;
};

export type NewTraceEvent = {
  id: string;
  projectId: string;
  type: string;
  schemaVersion?: number | null;
  sessionId?: string | null;
  occurredAt?: Date | null;
  receivedAt?: Date;
  ingestSource?: string | null;
  clientEventId: string;
  eventId?: string | null;
  sourceId?: string | null;
  invocationId?: string | null;
  traceId?: string | null;
  spanId?: string | null;
  turnId?: string | null;
  toolId?: string | null;
  skillId?: string | null;
  query?: string | null;
  origin?: string | null;
  tookMs?: number | null;
  errorMessage?: string | null;
  topK?: number | null;
  hitCount?: number | null;
  server?: string | null;
  searchId?: string | null;
  correlationId?: string | null;
  catalogVersion?: string | null;
  harness?: string | null;
  environment?: string | null;
  endUserId?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  costUsd?: string | null;
  payload: Record<string, unknown>;
};

/**
 * The one relation worth normalizing out of {@link traceEvents}: a row per hit in
 * a `search` / `skill_search` event's `hits` array, so "which skills were surfaced
 * in search but never invoked" is a plain anti-join instead of a jsonb scan.
 * `project_id` is promoted here (denormalized from the parent) so that query never
 * has to join back to `trace_events` just to scope by project.
 *
 * Known gap: `gateway_search.hits` is a bare count (u32) in the current SDK wire
 * schema, not an array — so gateway-mediated searches can't populate this table
 * yet (they still record `hit_count` on the parent). Fixable only SDK-side.
 */
/** A row of the ClickHouse table `trace_event_hits`, in the shape of the dropped Postgres table (ADR-0025). */
export type TraceEventHit = {
  id: string;
  traceEventId: string;
  projectId: string;
  endUserId: string | null;
  rank: number;
  targetType: string;
  targetId: string;
  score: number | null;
};

export type NewTraceEventHit = {
  id?: string;
  traceEventId: string;
  projectId: string;
  endUserId?: string | null;
  rank: number;
  targetType: string;
  targetId: string;
  score?: number | null;
};

/** Metadata-only dead-letter ledger for per-item runtime-event rejections. */
export const traceEventRejects = pgTable(
  "trace_event_rejects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    eventId: text("event_id"),
    type: text("type"),
    reason: text("reason").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sourceId: text("source_id"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("trace_event_rejects_project_time_idx").on(t.projectId, t.receivedAt),
    index("trace_event_rejects_received_at_idx").on(t.receivedAt, t.id),
  ],
);

/**
 * The commits of the transactions that wrote trace events to ClickHouse (`clickhouse-only.ts`).
 * The events go to ClickHouse inside the Postgres transaction that counts them, before its commit;
 * each such transaction adds its write stamp here, the `received_at` its events get. A stored event
 * whose stamp has no row was written by a transaction that never committed (a crash at the commit):
 * a retry stores and counts it again, as a clean run does. Pruned after
 * `RUNTIME_EVENT_RETENTION_DAYS` (`maintenance.ts`).
 */
export const traceEventCommits = pgTable(
  "trace_event_commits",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** `received_at` of the events, as ClickHouse time text (`YYYY-MM-DD HH:MM:SS.ffffff`, UTC). */
    writeStamp: text("write_stamp").notNull(),
    committedAt: timestamp("committed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.writeStamp] }),
    index("trace_event_commits_committed_at_idx").on(t.committedAt),
  ],
);

/** Exact, idempotently consolidated invocation totals from direct runtime facts. */
export const toolUsageCounters = pgTable(
  "tool_usage_counters",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    sourceId: text("source_id").notNull(),
    toolId: text("tool_id").notNull(),
    calls: bigint("calls", { mode: "number" }).notNull().default(0),
    errors: bigint("errors", { mode: "number" }).notNull().default(0),
    totalDurationMs: bigint("total_duration_ms", { mode: "number" }).notNull().default(0),
    firstUsedAt: timestamp("first_used_at", { withTimezone: true }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.sourceId, t.toolId] }),
    index("tool_usage_counters_project_calls_idx").on(t.projectId, t.calls),
  ],
);

export type TraceEventReject = typeof traceEventRejects.$inferSelect;
export type NewTraceEventReject = typeof traceEventRejects.$inferInsert;
export type ToolUsageCounter = typeof toolUsageCounters.$inferSelect;
export type NewToolUsageCounter = typeof toolUsageCounters.$inferInsert;

/**
 * The latest adaptive-ranking status each runtime source reported through a
 * `usage_ranking_status` event: on, off, paused, which graph revision it holds
 * and whether it learns into it. One row per (project, source), latest wins by
 * `observed_at`, upserted at ingest so the dashboard reads one row per runtime
 * instead of scanning events. Not pruned: it is current state, not a log.
 */
export const intentGraphRuntimeStatus = pgTable(
  "intent_graph_runtime_status",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    sourceId: text("source_id").notNull(),
    // active | inactive | unknown | paused, verbatim from the event.
    status: text("status").notNull(),
    // enabled | disabled | rebuilt, verbatim from the event.
    reason: text("reason").notNull(),
    rev: bigint("rev", { mode: "number" }),
    // The caller-supplied label on the graph the runtime ranks from, or last
    // ranked from: a disable report carries no key, so the previous one is
    // kept. "cloud" or "cloud/<source>" for a Cloud-built graph, the runtime's
    // own key, or null when the app never passed one.
    graphKey: text("graph_key"),
    learn: boolean("learn").notNull().default(true),
    model: text("model"),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.sourceId] })],
);

export type IntentGraphRuntimeStatusRow = typeof intentGraphRuntimeStatus.$inferSelect;
export type NewIntentGraphRuntimeStatusRow = typeof intentGraphRuntimeStatus.$inferInsert;
