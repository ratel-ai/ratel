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
/** A row of the ClickHouse table `traces`, in the shape of the dropped Postgres table (ADR-0025). */
export type TraceSummary = {
  projectId: string;
  traceId: string;
  startedAt: Date;
  durationMs: number;
  hasError: boolean;
  rootError: boolean | null;
  runFailed: boolean | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: string;
  toolCalls: number | null;
  llmCalls: number | null;
  firstInputTokens: number | null;
  idleMs: number | null;
  maxGapMs: number | null;
  finishReason: string | null;
  ttftMs: number | null;
  models: string[];
  tools: string[];
  serviceName: string | null;
  environment: string | null;
  agents: string[];
  mcpServers: string[];
  geoCountry: string | null;
  geoRegion: string | null;
  sessionId: string | null;
  endUserId: string | null;
  properties: Record<string, string>;
  spansMaxReceivedAt: Date;
  updatedAt: Date;
};

export type NewTraceSummary = {
  projectId: string;
  traceId: string;
  startedAt: Date;
  durationMs: number;
  hasError: boolean;
  rootError?: boolean | null;
  runFailed?: boolean | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: string;
  toolCalls?: number | null;
  llmCalls?: number | null;
  firstInputTokens?: number | null;
  idleMs?: number | null;
  maxGapMs?: number | null;
  finishReason?: string | null;
  ttftMs?: number | null;
  models?: string[];
  tools?: string[];
  serviceName?: string | null;
  environment?: string | null;
  agents?: string[];
  mcpServers?: string[];
  geoCountry?: string | null;
  geoRegion?: string | null;
  sessionId?: string | null;
  endUserId?: string | null;
  properties?: Record<string, string>;
  spansMaxReceivedAt: Date;
  updatedAt?: Date;
};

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
