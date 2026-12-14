import type { ClickHouseClient } from "@clickhouse/client";
import {
  chTraceEventColumns,
  fromChTraceEvent,
  type TraceEventRow,
} from "@/lib/ingest/trace-events/clickhouse-read";
import {
  type ChSql,
  ch,
  chRows,
  fromChDateTimeOrNull,
  join,
  raw,
} from "@/lib/platform/clickhouse/read-sql";
import type { ExperimentWindow } from "@/lib/synthesis/experiments/service";

/**
 * Match quality's reads of `trace_events` and `trace_event_hits` on ClickHouse (ADR-0025,
 * RTL-2268), for `search-source.ts` and `evidence.ts`. `analyzed` is the analysis filter of
 * `analysisReadClient`, for the reads it applies to.
 */

const SEARCHES = (projectId: string, since: Date, until?: Date, analyzed?: ChSql): ChSql =>
  ch`project_id = ${projectId} AND type = 'search' AND query IS NOT NULL
    AND occurred_at >= ${since}${until ? ch` AND occurred_at < ${until}` : ch``}${
      analyzed ? ch` AND ${analyzed}` : ch``
    }`;

/** `countCapturedSearches`: searches with their query text, in a window. */
export async function countCapturedSearchesCh(
  client: ClickHouseClient,
  projectId: string,
  window: ExperimentWindow,
  analyzed?: ChSql,
): Promise<number> {
  const [row] = await chRows<{ n: number }>(
    client,
    ch`SELECT toInt64(count()) AS n FROM trace_events FINAL
      WHERE ${SEARCHES(projectId, window.since, window.until, analyzed)}`,
  );
  return row?.n ?? 0;
}

/** `countCapturedSearchesPerWindow`: the count per window start and the earliest search. */
export async function countCapturedSearchesSinceCh(
  client: ClickHouseClient,
  projectId: string,
  starts: readonly Date[],
  analyzed?: ChSql,
): Promise<{ counts: number[]; earliest: Date | null }> {
  const oldest = new Date(Math.min(...starts.map((start) => start.getTime())));
  const columns = starts.map(
    (start, index) => ch`toInt64(countIf(occurred_at >= ${start})) AS ${raw(`c${index}`)}`,
  );
  const [row] = await chRows<Record<string, number | string | null>>(
    client,
    ch`SELECT toString(minOrNull(occurred_at)) AS earliest, ${join(columns, ", ")}
      FROM trace_events FINAL WHERE ${SEARCHES(projectId, oldest, undefined, analyzed)}`,
  );
  return {
    counts: starts.map((_, index) => Number(row?.[`c${index}`] ?? 0)),
    earliest: fromChDateTimeOrNull(row?.earliest as string | null | undefined),
  };
}

/** `listSearchTelemetryProjects`: the projects with a captured search in the window. */
export async function searchTelemetryProjectIdsCh(
  client: ClickHouseClient,
  window: ExperimentWindow,
): Promise<string[]> {
  const rows = await chRows<{ projectId: string }>(
    client,
    ch`SELECT DISTINCT project_id AS projectId FROM trace_events FINAL
      WHERE type = 'search' AND query IS NOT NULL
        AND event_time >= ${window.since} AND event_time < ${window.until}
        AND occurred_at >= ${window.since} AND occurred_at < ${window.until}`,
  );
  return rows.map((row) => row.projectId);
}

/** `loadSearchSelections`: the window's newest captured searches, at most `limit`. */
export async function loadSearchEventsCh(
  client: ClickHouseClient,
  projectId: string,
  window: ExperimentWindow,
  limit: number,
  analyzed?: ChSql,
): Promise<Pick<TraceEventRow, "id" | "searchId" | "occurredAt" | "query">[]> {
  const columns = ["id", "searchId", "occurredAt", "query"] as const;
  const rows = await chRows<Record<string, unknown>>(
    client,
    ch`SELECT ${chTraceEventColumns(columns)} FROM trace_events FINAL
      WHERE ${SEARCHES(projectId, window.since, window.until, analyzed)}
      ORDER BY occurred_at DESC LIMIT ${count(limit)}`,
  );
  return rows.map((row) => fromChTraceEvent(row, columns));
}

/** The tool hits of these searches, in rank order per event. */
export async function loadToolHitsCh(
  client: ClickHouseClient,
  projectId: string,
  eventIds: readonly string[],
): Promise<{ eventId: string; targetId: string }[]> {
  return chRows<{ eventId: string; targetId: string }>(
    client,
    ch`SELECT trace_event_id AS eventId, target_id AS targetId FROM trace_event_hits FINAL
      WHERE project_id = ${projectId} AND trace_event_id IN ${[...eventIds]}
        AND target_type = 'tool'
      ORDER BY trace_event_id, rank`,
  );
}

/** `loadInvokedToolsBySearchId`: the invocations that name these search ids, oldest first. */
export async function loadInvocationsCh(
  client: ClickHouseClient,
  projectId: string,
  types: readonly string[],
  searchIds: readonly string[],
  since: Date,
  until: Date,
): Promise<{ searchId: string; toolId: string }[]> {
  return chRows<{ searchId: string; toolId: string }>(
    client,
    ch`SELECT search_id AS searchId, tool_id AS toolId FROM trace_events FINAL
      WHERE project_id = ${projectId} AND type IN ${[...types]}
        AND search_id IN ${[...searchIds]} AND tool_id IS NOT NULL
        AND occurred_at >= ${since} AND occurred_at <= ${until}
      ORDER BY occurred_at`,
  );
}

/** `observeRetrieval`: the payload and top k of the window's newest searches. */
export async function loadRecentSearchPayloadsCh(
  client: ClickHouseClient,
  projectId: string,
  window: ExperimentWindow,
  limit: number,
): Promise<Pick<TraceEventRow, "payload" | "topK">[]> {
  const columns = ["payload", "topK"] as const;
  const rows = await chRows<Record<string, unknown>>(
    client,
    ch`SELECT ${chTraceEventColumns(columns)} FROM trace_events FINAL
      WHERE project_id = ${projectId} AND type = 'search'
        AND occurred_at >= ${window.since} AND occurred_at <= ${window.until}
      ORDER BY occurred_at DESC LIMIT ${count(limit)}`,
  );
  return rows.map((row) => fromChTraceEvent(row, columns));
}

/** A row count as fixed SQL text. */
function count(value: number): ChSql {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`not a count: ${value}`);
  return raw(String(value));
}
