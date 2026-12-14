import { PROBLEMS_DEMO_SOURCE, type ProblemsDemoEvent, problemsDemoEventId } from "./problems-demo";

/**
 * The session issues demo as `trace_events` rows, and the insert that stores
 * them. Rows go in as an SDK or an OpenTelemetry export would have left them
 * (runtime events with their payload; one-row tool calls and model calls for
 * the OTel lane), received a moment after they happened.
 */

const RECEIVED_LAG_MS = 1_400;
const INSERT_CHUNK = 400;

const COLUMNS = [
  "id",
  "project_id",
  "type",
  "schema_version",
  "session_id",
  "occurred_at",
  "received_at",
  "ingest_source",
  "client_event_id",
  "event_id",
  "source_id",
  "invocation_id",
  "tool_id",
  "query",
  "origin",
  "took_ms",
  "error_message",
  "input_tokens",
  "output_tokens",
  "payload",
] as const;

type Column = (typeof COLUMNS)[number];
export type ProblemsDemoRow = Record<Column, string | number | null>;

/** What both `pg` clients and PGlite offer. */
export interface QueryClient {
  query(text: string, params?: unknown[]): Promise<unknown>;
}

export function problemsDemoTraceRows(
  projectId: string,
  events: readonly ProblemsDemoEvent[],
): ProblemsDemoRow[] {
  return events.map((event) => {
    const runtime = event.ingestSource === "runtime";
    return {
      id: problemsDemoEventId(projectId, event.key),
      project_id: projectId,
      type: event.type,
      schema_version: runtime ? 2 : 1,
      session_id: event.sessionId,
      occurred_at: new Date(event.at).toISOString(),
      received_at: new Date(event.at + RECEIVED_LAG_MS).toISOString(),
      ingest_source: event.ingestSource,
      client_event_id: `problems-demo:${event.key}`,
      event_id: runtime ? `problems-demo:${event.key}` : null,
      source_id: PROBLEMS_DEMO_SOURCE,
      invocation_id: event.invocationId,
      tool_id: event.toolId,
      query: event.query,
      origin: typeof event.payload.origin === "string" ? event.payload.origin : null,
      took_ms: event.tookMs,
      error_message: event.error,
      input_tokens: event.inputTokens,
      output_tokens: event.outputTokens,
      payload: JSON.stringify(event.payload),
    };
  });
}

/** Store the demo's events under a project; returns how many rows went in. */
export async function insertProblemsDemo(
  client: QueryClient,
  projectId: string,
  events: readonly ProblemsDemoEvent[],
): Promise<number> {
  const rows = problemsDemoTraceRows(projectId, events);
  for (let offset = 0; offset < rows.length; offset += INSERT_CHUNK) {
    const params: unknown[] = [];
    const tuples = rows.slice(offset, offset + INSERT_CHUNK).map((row) => {
      const slots = COLUMNS.map((column) => {
        params.push(row[column]);
        return column === "payload" ? `$${params.length}::jsonb` : `$${params.length}`;
      });
      return `(${slots.join(", ")})`;
    });
    // clickhouse-write: a demo seed of a local database; backfill_project_telemetry copies it.
    // clickhouse-only: the demo seed is for a local database without the setting.
    await client.query(
      `insert into trace_events (${COLUMNS.join(", ")}) values ${tuples.join(", ")}`,
      params,
    );
  }
  return rows.length;
}
