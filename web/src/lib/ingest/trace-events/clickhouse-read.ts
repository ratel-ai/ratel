import type { ClickHouseClient } from "@clickhouse/client";
import { and, eq, inArray } from "drizzle-orm";
import { all, type ChSql, ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import { traceEvents } from "./schema";

/**
 * Reads of `trace_events` rows on either store (ADR-0025, RTL-2267): ClickHouse when the trace
 * reads use it (`telemetryReadClient`), else Postgres. A row comes back in the shape Drizzle gives
 * for the Postgres table: times as Dates, the payload as an object, `cost_usd` as `numeric` text.
 */

export type TraceEventRow = typeof traceEvents.$inferSelect;
export type TraceEventColumn = keyof TraceEventRow;
export type TraceEventsDb = Pick<ReturnType<typeof getDb>, "select">;

const ID_CHUNK = 500;

const CH_COLUMNS: Record<TraceEventColumn, string> = {
  id: "id",
  projectId: "project_id",
  type: "type",
  schemaVersion: "schema_version",
  sessionId: "session_id",
  occurredAt: "occurred_at",
  receivedAt: "received_at",
  ingestSource: "ingest_source",
  clientEventId: "client_event_id",
  eventId: "event_id",
  sourceId: "source_id",
  invocationId: "invocation_id",
  traceId: "trace_id",
  spanId: "span_id",
  turnId: "turn_id",
  toolId: "tool_id",
  skillId: "skill_id",
  query: "query",
  origin: "origin",
  tookMs: "took_ms",
  errorMessage: "error_message",
  topK: "top_k",
  hitCount: "hit_count",
  server: "server",
  searchId: "search_id",
  correlationId: "correlation_id",
  catalogVersion: "catalog_version",
  harness: "harness",
  environment: "environment",
  endUserId: "end_user_id",
  inputTokens: "input_tokens",
  outputTokens: "output_tokens",
  costUsd: "cost_usd",
  payload: "payload",
};

const TIMES = new Set<TraceEventColumn>(["occurredAt", "receivedAt"]);

/** The ClickHouse select list of these columns, each named as its Drizzle field. */
export function chTraceEventColumns(columns: readonly TraceEventColumn[], alias = ""): ChSql {
  const prefix = alias ? `${alias}.` : "";
  return raw(
    columns
      .map((column) => {
        const name = `${prefix}${CH_COLUMNS[column]}`;
        return TIMES.has(column) ? `toString(${name}) AS ${column}` : `${name} AS ${column}`;
      })
      .join(", "),
  );
}

/** A ClickHouse row of `chTraceEventColumns` in the shape Drizzle gives. */
export function fromChTraceEvent<K extends TraceEventColumn>(
  row: Record<string, unknown>,
  columns: readonly K[],
): Pick<TraceEventRow, K> {
  const out: Record<string, unknown> = {};
  for (const column of columns) {
    const value = row[column];
    if (value == null) out[column] = null;
    else if (TIMES.has(column)) out[column] = new Date(`${String(value).replace(" ", "T")}Z`);
    else if (column === "payload") out[column] = JSON.parse(String(value));
    else if (column === "costUsd") out[column] = Number(value).toFixed(6);
    else out[column] = value;
  }
  return out as Pick<TraceEventRow, K>;
}

/**
 * `payload ->> 'key'` of Postgres on the ClickHouse payload (JSON text): a string as is, another
 * value as its JSON text, null when the key is absent or null. `key` is the code's own name.
 */
export function chPayloadText(key: string): ChSql {
  if (!/^[a-z_][a-z0-9_]*$/i.test(key)) throw new Error(`not a payload key: ${key}`);
  return raw(`multiIf(NOT JSONHas(payload, '${key}'), NULL,
    JSONType(payload, '${key}') = 'Null', NULL,
    JSONType(payload, '${key}') = 'String', JSONExtractString(payload, '${key}'),
    JSONExtractRaw(payload, '${key}'))`);
}

/** Which events: by id or by trace id. The list is read in chunks. */
export type TraceEventFilter = { ids: readonly string[] } | { traceIds: readonly string[] };

/**
 * The project's events with these ids or trace ids, these columns only. An empty list matches no
 * row. Rows come in no order; a caller that needs one sorts them.
 */
export async function readTraceEvents<K extends TraceEventColumn>(
  db: TraceEventsDb,
  projectId: string,
  filter: TraceEventFilter,
  columns: readonly K[],
): Promise<Pick<TraceEventRow, K>[]> {
  const [key, list] =
    "ids" in filter ? (["ids", filter.ids] as const) : (["traceIds", filter.traceIds] as const);
  if (list.length === 0) return [];
  const unique = [...new Set(list)];
  const client = await telemetryReadClient();
  const out: Pick<TraceEventRow, K>[] = [];
  for (let i = 0; i < unique.length; i += ID_CHUNK) {
    const chunk = unique.slice(i, i + ID_CHUNK);
    out.push(
      ...(client
        ? await readFromClickHouse(client, projectId, key, chunk, columns)
        : await readFromPostgres(db, projectId, key, chunk, columns)),
    );
  }
  return out;
}

async function readFromClickHouse<K extends TraceEventColumn>(
  client: ClickHouseClient,
  projectId: string,
  key: "ids" | "traceIds",
  chunk: readonly string[],
  columns: readonly K[],
): Promise<Pick<TraceEventRow, K>[]> {
  const rows = await chRows<Record<string, unknown>>(
    client,
    ch`SELECT ${chTraceEventColumns(columns)} FROM trace_events FINAL
      WHERE project_id = ${projectId}
        AND ${key === "ids" ? ch`id IN ${[...chunk]}` : ch`trace_id IN ${[...chunk]}`}`,
  );
  return rows.map((row) => fromChTraceEvent(row, columns));
}

async function readFromPostgres<K extends TraceEventColumn>(
  db: TraceEventsDb,
  projectId: string,
  key: "ids" | "traceIds",
  chunk: readonly string[],
  columns: readonly K[],
): Promise<Pick<TraceEventRow, K>[]> {
  const fields = Object.fromEntries(columns.map((column) => [column, traceEvents[column]]));
  const rows = await db
    .select(fields as Record<K, (typeof traceEvents)[K]>)
    .from(traceEvents)
    .where(
      and(
        eq(traceEvents.projectId, projectId),
        inArray(key === "ids" ? traceEvents.id : traceEvents.traceId, [...chunk]),
      ),
    );
  return rows as unknown as Pick<TraceEventRow, K>[];
}

const TOP_SEARCH_TYPES = ["search", "skill_search", "gateway_search"];

/** `listTopSearchQueries` on ClickHouse. */
export async function listTopSearchQueriesCh(
  client: ClickHouseClient,
  projectId: string,
  opts: { since?: Date; limit?: number; endUserId?: string } = {},
): Promise<Array<{ query: string; searches: number }>> {
  const since = opts.since ?? new Date(Date.now() - 7 * 86_400_000);
  return chRows(
    client,
    ch`SELECT assumeNotNull(query) AS query, toInt64(count()) AS searches
      FROM trace_events FINAL
      WHERE ${all(
        ch`project_id = ${projectId} AND type IN ${TOP_SEARCH_TYPES} AND query IS NOT NULL`,
        ch`event_time >= ${since}`,
        opts.endUserId ? ch`end_user_id = ${opts.endUserId}` : undefined,
      )}
      GROUP BY query
      ORDER BY searches DESC, query ASC
      LIMIT ${raw(String(Math.max(0, Math.floor(opts.limit ?? 50))))}`,
  );
}
