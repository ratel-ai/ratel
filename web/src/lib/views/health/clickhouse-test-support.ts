import type { ProblemsDemoEvent } from "@/lib/console/seed/problems-demo";
import { problemsDemoTraceRows } from "@/lib/console/seed/problems-demo-store";
import type { BuildableTraceEvent } from "@/lib/ingest/trace-events/clickhouse-write";
import { type ChSql, ch, chRows, render } from "@/lib/platform/clickhouse/read-sql";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import {
  mergeTestClickHouseParts,
  testProcessClickHouse,
} from "@/lib/platform/clickhouse/test-support";

/**
 * Agent health's test helpers for the trace events in the test process's ClickHouse (ADR-0025):
 * the session issues demo seeded there, a read of the stored rows, and the prune of a project's
 * events.
 */

const date = (value: string | number | null) => (value === null ? null : new Date(value));
const text = (value: string | number | null) => (value === null ? null : String(value));
const number = (value: string | number | null) => (value === null ? null : Number(value));

/**
 * The session issues demo's events of a project, written to ClickHouse as the app writes them.
 * `edit` changes an event before it is written; written again, an event replaces the one before.
 */
export async function seedProblemsDemo(
  projectId: string,
  events: readonly ProblemsDemoEvent[],
  edit: (row: BuildableTraceEvent) => BuildableTraceEvent = (row) => row,
): Promise<number> {
  const rows = problemsDemoTraceRows(projectId, events);
  await seedTraceEvents(
    rows.map((row) =>
      edit({
        id: String(row.id),
        projectId,
        type: String(row.type),
        schemaVersion: number(row.schema_version),
        sessionId: text(row.session_id),
        occurredAt: date(row.occurred_at),
        receivedAt: date(row.received_at) ?? new Date(),
        ingestSource: text(row.ingest_source),
        clientEventId: String(row.client_event_id),
        eventId: text(row.event_id),
        sourceId: text(row.source_id),
        invocationId: text(row.invocation_id),
        toolId: text(row.tool_id),
        query: text(row.query),
        origin: text(row.origin),
        tookMs: number(row.took_ms),
        errorMessage: text(row.error_message),
        inputTokens: number(row.input_tokens),
        outputTokens: number(row.output_tokens),
        payload: JSON.parse(String(row.payload)) as Record<string, unknown>,
      }),
    ),
  );
  // Each test of a file seeds the demo again: without the merge every seed slows the reads after it.
  await mergeTestClickHouseParts();
  return rows.length;
}

function client() {
  const process = testProcessClickHouse();
  if (!process) throw new Error("TEST_CLICKHOUSE_URL is not set: these tests need ClickHouse");
  return process.client;
}

/** Rows of a query on the test process's ClickHouse. */
export function chTestRows<T>(query: ChSql): Promise<T[]> {
  return chRows<T>(client(), query);
}

/**
 * Deletes a project's trace events, or those of some sessions, as the 30-day prune leaves them:
 * the events, their hits and the tool calls derived from them.
 */
export async function deleteTraceEvents(
  projectId: string,
  sessionIds?: readonly string[],
): Promise<void> {
  const sessions = sessionIds ? ch` AND session_id IN ${[...sessionIds]}` : ch``;
  const run = async (statement: ChSql) => {
    const { query, params } = render(statement);
    await client().command({
      query,
      query_params: params,
      clickhouse_settings: { lightweight_deletes_sync: "2" },
    });
  };
  await run(ch`DELETE FROM trace_event_hits WHERE project_id = ${projectId} AND trace_event_id IN (
    SELECT id FROM trace_events WHERE project_id = ${projectId}${sessions})`);
  await run(ch`DELETE FROM tool_calls WHERE project_id = ${projectId}${sessions}`);
  await run(ch`DELETE FROM trace_events WHERE project_id = ${projectId}${sessions}`);
}
