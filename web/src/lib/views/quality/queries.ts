import type { ClickHouseClient } from "@clickhouse/client";
import { ch, chRows, fromChDateTimeOrNull, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { experimentLogsCh, tracesWithSpansCh } from "@/lib/synthesis/quality/clickhouse";

/**
 * The two reads Quality v2 adds: which run a search happened in, and whether
 * that run's trace was kept. Everything else reuses the match-quality and
 * calibration queries. A link to a trace that was never stored is a link to a
 * 404, and a link to another search's trace is worse, so a search only gets
 * one when its own record carries a trace that has spans.
 *
 * Ids are not unique over time (`trace_events.search_id` comes from the SDK
 * and is reused across sessions), so both lookups are bounded by the window
 * the search was read from, ordered, and matched on the sighting's own time.
 *
 * The logs, spans and trace events are read from ClickHouse (`platform/clickhouse/read-store.ts`).
 */

/** The Postgres handle callers may still pass; the reads no longer use it. */
type Db = unknown;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMPARISON_EVENT = "ratel.experiment.comparison";

/** One search as the page read it: its selection id and when it happened. */
export interface Sighting {
  selectionId: string;
  occurredAt: Date;
}

export interface TraceCandidate {
  /** Every id the record answers to (the SDK's search id and the event's own id). */
  keys: readonly (string | null)[];
  occurredAt: Date | null;
  traceId: string | null;
}

/**
 * Each sighting's trace, from candidate records: same key AND same instant.
 * A reused id from another moment never matches, so it can never lend its run.
 */
export function matchSightings(
  sightings: readonly Sighting[],
  candidates: readonly TraceCandidate[],
): Map<string, string> {
  const byKeyAndTime = new Map<string, string>();
  for (const candidate of candidates) {
    if (!candidate.traceId || !candidate.occurredAt) continue;
    for (const key of candidate.keys) {
      if (key) byKeyAndTime.set(`${key}\u0000${candidate.occurredAt.getTime()}`, candidate.traceId);
    }
  }
  const traces = new Map<string, string>();
  for (const sighting of sightings) {
    const traceId = byKeyAndTime.get(
      `${sighting.selectionId}\u0000${sighting.occurredAt.getTime()}`,
    );
    if (traceId) traces.set(sighting.selectionId, traceId);
  }
  return traces;
}

/** Trace ids for search-telemetry sightings, keyed by selection id. */
export async function searchTraceIds(
  projectId: string,
  sightings: readonly Sighting[],
  window: { since: Date; until: Date },
  _db?: Db,
): Promise<Map<string, string>> {
  if (sightings.length === 0) return new Map();
  const ids = [...new Set(sightings.map((sighting) => sighting.selectionId))];
  const eventIds = ids.filter((id) => UUID.test(id));
  const rows = await searchEventsCh(await telemetryReadClient(), projectId, ids, eventIds, window);
  return matchSightings(
    sightings,
    rows.map((row) => ({
      keys: [row.searchId, row.id],
      occurredAt: toDate(row.occurredAt),
      traceId: row.traceId,
    })),
  );
}

/** Trace ids for one experiment's sightings, from its comparison records. */
export async function experimentTraceIds(
  projectId: string,
  experimentName: string,
  sightings: readonly Sighting[],
  window: { since: Date; until: Date },
  _db?: Db,
): Promise<Map<string, string>> {
  if (sightings.length === 0) return new Map();
  const ids = [...new Set(sightings.map((sighting) => sighting.selectionId))];
  const logs = await experimentLogsCh(
    await telemetryReadClient(),
    {
      projectId,
      eventName: COMPARISON_EVENT,
      experimentName,
      selectionIds: ids,
      withTrace: true,
      window,
    },
    "asc",
  );
  const rows = logs.map((log) => ({
    selectionId: log.experimentSelectionId,
    traceId: log.traceId,
    occurredAt: log.occurredAt,
  }));
  return matchSightings(
    sightings,
    rows.map((row) => ({
      keys: [row.selectionId],
      occurredAt: toDate(row.occurredAt),
      traceId: row.traceId,
    })),
  );
}

/** The subset of trace ids that have at least one stored span. */
export async function tracesWithSpans(
  projectId: string,
  traceIds: readonly string[],
  _db?: Db,
): Promise<Set<string>> {
  const unique = [...new Set(traceIds)];
  if (unique.length === 0) return new Set();
  return new Set(await tracesWithSpansCh(await telemetryReadClient(), projectId, unique));
}

/** The search events of `searchTraceIds` on ClickHouse, in the same shape and order. */
async function searchEventsCh(
  client: ClickHouseClient,
  projectId: string,
  ids: readonly string[],
  eventIds: readonly string[],
  window: { since: Date; until: Date },
): Promise<
  { id: string; searchId: string | null; traceId: string | null; occurredAt: Date | null }[]
> {
  const rows = await chRows<{
    id: string;
    searchId: string | null;
    traceId: string | null;
    occurred: string | null;
  }>(
    client,
    ch`SELECT id, search_id AS searchId, trace_id AS traceId, toString(occurred_at) AS occurred
      FROM trace_events FINAL
      WHERE project_id = ${projectId} AND type = 'search' AND trace_id IS NOT NULL
        AND occurred_at >= ${window.since} AND occurred_at < ${window.until}
        AND (search_id IN ${[...ids]}${eventIds.length > 0 ? ch` OR id IN ${[...eventIds]}` : raw("")})
      ORDER BY occurred_at, id`,
  );
  return rows.map(({ occurred, ...row }) => ({
    ...row,
    occurredAt: fromChDateTimeOrNull(occurred),
  }));
}

function toDate(value: Date | string | null): Date | null {
  if (value === null) return null;
  return value instanceof Date ? value : new Date(value);
}
