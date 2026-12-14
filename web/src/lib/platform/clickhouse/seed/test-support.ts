import "@/lib/ingest/otlp/clickhouse-write";
import "@/lib/ingest/trace-events/clickhouse-write";
import "@/lib/synthesis/traces/clickhouse-write";
import "@/lib/views/scorers/clickhouse-write";
import {
  buildLogRow,
  buildSpanRow,
  logsReader,
  spansReader,
} from "@/lib/ingest/otlp/clickhouse-write";
import type { NewOtelLog, NewOtelSpan } from "@/lib/ingest/otlp/schema";
import {
  type BuildableHit,
  type BuildableTraceEvent,
  buildToolCallRow,
  buildTraceEventHitRows,
  buildTraceEventRow,
} from "@/lib/ingest/trace-events/clickhouse-write";
import { type BuiltRow, writeVersion } from "@/lib/platform/clickhouse/only";
import { type OnlyWriter, writeClickHouseRows } from "@/lib/platform/clickhouse/write";
import {
  buildTraceRow,
  type TraceSummaryRow,
  tracesReader,
} from "@/lib/synthesis/traces/clickhouse-write";
import { buildScoreRow, scoresReader } from "@/lib/views/scorers/clickhouse-write";
import type { traceScores } from "@/lib/views/scorers/schema";

/**
 * Test seeds of the trace data, written to ClickHouse as the app writes them (ADR-0025): each
 * table's row builder, then `writeClickHouseRows`. The test preload (`scripts/test-clickhouse.mts`)
 * points the process at its own ClickHouse database, so a seed here is what the readers read.
 * A test that goes through the app's own writers (`insertOtelSpans`, `insertOtelLogs`, the trace
 * event consolidation, the score store) needs none of these.
 *
 * Each row takes the Postgres insert shape it had before (`NewOtelSpan`, …) with its `projectId`.
 */

const SPANS: OnlyWriter = { ...spansReader, table: "spans" };
const LOGS: OnlyWriter = { ...logsReader, table: "logs" };
const TRACES: OnlyWriter = { ...tracesReader, table: "traces" };
const SCORES: OnlyWriter = { ...scoresReader, table: "scores" };
const EVENTS: OnlyWriter = { table: "trace_events", keyExpr: "id" };
const HITS: OnlyWriter = { table: "trace_event_hits", keyExpr: "trace_event_id" };
const TOOL_CALLS: OnlyWriter = { table: "tool_calls", keyExpr: "id" };

function byProject<T extends { projectId: string }>(rows: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const list = out.get(row.projectId) ?? [];
    list.push(row);
    out.set(row.projectId, list);
  }
  return out;
}

async function write<T extends { projectId: string }>(
  writer: OnlyWriter,
  rows: readonly T[],
  build: (row: T, version: number) => BuiltRow | BuiltRow[] | null,
): Promise<void> {
  const version = writeVersion();
  for (const [projectId, list] of byProject(rows)) {
    const built = list.flatMap((row) => build(row, version) ?? []);
    await writeClickHouseRows(null, writer, projectId, built);
  }
}

const receivedOf = (row: { receivedAt?: Date | string | null }): Date =>
  row.receivedAt ? new Date(row.receivedAt) : new Date();

/** Spans, as `otel_spans` rows. */
export async function seedSpans(rows: readonly (NewOtelSpan & { projectId: string })[]) {
  await write(SPANS, rows, (row, version) => buildSpanRow(row, version, receivedOf(row)));
}

/** Logs, as `otel_logs` rows. */
export async function seedLogs(rows: readonly (NewOtelLog & { projectId: string })[]) {
  await write(LOGS, rows, (row, version) => buildLogRow(row, version, receivedOf(row)));
}

/** Trace summaries, as `otel_trace_summaries` rows. */
export async function seedTraceSummaries(rows: readonly TraceSummaryRow[]) {
  await write(TRACES, rows, (row, version) =>
    buildTraceRow(row, version, row.updatedAt ? new Date(row.updatedAt) : new Date()),
  );
}

/** Scores, as `trace_scores` rows. */
export async function seedScores(rows: readonly (typeof traceScores.$inferInsert)[]) {
  await write(SCORES, rows, (row, version) =>
    buildScoreRow(row, version, row.scoredAt ? new Date(row.scoredAt) : new Date()),
  );
}

/** Trace events with their hits, and the tool calls the app derives from them. */
export async function seedTraceEvents(
  events: readonly (BuildableTraceEvent & { hits?: readonly BuildableHit[] })[],
) {
  const version = writeVersion();
  for (const [projectId, list] of byProject(events)) {
    const received = (row: BuildableTraceEvent) => receivedOf(row);
    await writeClickHouseRows(
      null,
      HITS,
      projectId,
      list.flatMap((row) => buildTraceEventHitRows(row, row.hits ?? [], version, received(row))),
    );
    await writeClickHouseRows(
      null,
      TOOL_CALLS,
      projectId,
      list.flatMap((row) => buildToolCallRow(row, version, received(row)) ?? []),
    );
    await writeClickHouseRows(
      null,
      EVENTS,
      projectId,
      list.map((row) => buildTraceEventRow(row, version, received(row))),
    );
  }
}
