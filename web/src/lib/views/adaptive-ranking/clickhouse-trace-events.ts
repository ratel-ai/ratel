import type { ClickHouseClient } from "@clickhouse/client";
import {
  type ChSql,
  ch,
  chRows,
  fromChDateTimeOrNull,
  raw,
} from "@/lib/platform/clickhouse/read-sql";

/**
 * The Boost reads of `trace_events` and `trace_event_hits` on ClickHouse (ADR-0025, RTL-2267),
 * each with the result of its Postgres query in `queries.ts`. ClickHouse has no correlated
 * subquery, so the status rows (Postgres) come in as arguments and the per-source bounds are
 * worked out here.
 */

/** `payload ->> key`: the value as text, null when it is missing or JSON null. */
function payloadText(key: string, column = "payload"): ChSql {
  const p = raw(column);
  return ch`if(JSONType(${p}, ${key}) = 'Null', NULL,
    if(JSONType(${p}, ${key}) = 'String', JSONExtractString(${p}, ${key}), JSONExtractRaw(${p}, ${key})))`;
}

/** The counts of `loadOutcomesAroundLive`, one row per side of `liveAt`. */
export async function outcomesAroundLiveCh(
  client: ClickHouseClient,
  args: { projectId: string; sourceId: string | null; liveAt: Date; from: Date; until: Date },
): Promise<{ after: boolean; turns: number; confirmed: number; at5: number }[]> {
  const { projectId, sourceId, liveAt, from, until } = args;
  const events = ch`
    SELECT id, type, session_id, tool_id,
      coalesce(turn_id, ${payloadText("turn_id")}) AS turn,
      event_time AS at, event_time >= ${liveAt} AS after
    FROM trace_events FINAL
    WHERE project_id = ${projectId} AND ingest_source = 'runtime'
      AND type IN ('search', 'invoke_start')
      AND received_at >= ${from} AND received_at < ${until}
      AND ${sourceId === null ? raw("1") : ch`source_id = ${sourceId}`}`;
  const [row] = await chRows<Record<string, number>>(
    client,
    ch`WITH
      events AS (${events}),
      turns AS (
        SELECT max(after) AS after FROM events
        WHERE turn IS NOT NULL AND type = 'search'
        GROUP BY session_id, turn
      ),
      numbered AS (
        SELECT id, type, session_id, turn, tool_id, after,
          countIf(type = 'search') OVER (
            PARTITION BY session_id, turn
            ORDER BY at, if(type = 'search', 0, 1), id
            ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS search_no
        FROM events
        WHERE turn IS NOT NULL
      ),
      hits AS (
        SELECT trace_event_id, target_id, min(rank) AS rank
        FROM trace_event_hits FINAL
        WHERE project_id = ${projectId} AND target_type = 'tool'
          AND trace_event_id IN (SELECT id FROM events WHERE type = 'search')
        GROUP BY trace_event_id, target_id
      ),
      confirmed AS (
        SELECT i.after AS after, h.rank AS rank
        FROM (SELECT * FROM numbered WHERE type = 'invoke_start' AND tool_id IS NOT NULL
            AND session_id IS NOT NULL) AS i
        INNER JOIN (SELECT * FROM numbered WHERE type = 'search' AND session_id IS NOT NULL
            AND id IN (SELECT trace_event_id FROM hits)) AS s
          ON s.session_id = i.session_id AND s.turn = i.turn AND s.search_no = i.search_no
        LEFT JOIN hits AS h ON h.trace_event_id = s.id AND h.target_id = i.tool_id
      )
    SELECT
      (SELECT count() FROM turns WHERE NOT after) AS turns_before,
      (SELECT count() FROM turns WHERE after) AS turns_after,
      (SELECT count() FROM confirmed WHERE NOT after) AS confirmed_before,
      (SELECT count() FROM confirmed WHERE after) AS confirmed_after,
      (SELECT countIf(rank < 5) FROM confirmed WHERE NOT after) AS at5_before,
      (SELECT countIf(rank < 5) FROM confirmed WHERE after) AS at5_after`,
  );
  return [false, true].map((after) => {
    const side = after ? "after" : "before";
    return {
      after,
      turns: Number(row?.[`turns_${side}`] ?? 0),
      confirmed: Number(row?.[`confirmed_${side}`] ?? 0),
      at5: Number(row?.[`at5_${side}`] ?? 0),
    };
  });
}

/** A runtime's status row: which graph it ranks from now. */
export interface RuntimeGraph {
  sourceId: string;
  graphKey: string;
}

/**
 * When each source moved onto its current graph (`switchedToCurrentGraph` in `queries.ts`): the
 * first status naming its current graph after the last status naming another one; null when it
 * never named another graph. Times are ClickHouse `DateTime64(6)` text, which sorts as it reads.
 */
async function switchedAt(
  client: ClickHouseClient,
  projectId: string,
  statuses: readonly RuntimeGraph[],
): Promise<Map<RuntimeGraph, string | null>> {
  const out = new Map<RuntimeGraph, string | null>();
  if (statuses.length === 0) return out;
  const sources = [...new Set(statuses.map((status) => status.sourceId))];
  const keyText = payloadText("graph_key");
  const latest = await chRows<{ sourceId: string; graphKey: string; last: string }>(
    client,
    ch`SELECT source_id AS sourceId, ${keyText} AS graphKey, toString(max(event_time)) AS last
      FROM trace_events FINAL
      WHERE project_id = ${projectId} AND source_id IN ${sources}
        AND type = 'usage_ranking_status' AND ${keyText} IS NOT NULL
      GROUP BY sourceId, graphKey`,
  );
  for (const status of statuses) {
    const others = latest.filter(
      (row) => row.sourceId === status.sourceId && row.graphKey !== status.graphKey,
    );
    if (others.length === 0) {
      out.set(status, null);
      continue;
    }
    const lastOther = others.map((row) => row.last).sort((a, b) => b.localeCompare(a))[0];
    const [row] = await chRows<{ at: string | null }>(
      client,
      ch`SELECT toString(min(event_time)) AS at FROM trace_events FINAL
        WHERE project_id = ${projectId} AND source_id = ${status.sourceId}
          AND type = 'usage_ranking_status' AND ${keyText} = ${status.graphKey}
          AND event_time > toDateTime64(${lastOther}, 6, 'UTC')
        HAVING count() > 0`,
    );
    out.set(status, row?.at ?? null);
  }
  return out;
}

const MATCHED_BOOST = ch`type = 'usage_boost' AND ${payloadText("intent")} IS NOT NULL`;

/** `listBoostingGraphKeysSince` on ClickHouse, for the project's status rows with a graph key. */
export async function boostingGraphKeysSinceCh(
  client: ClickHouseClient,
  projectId: string,
  since: Date,
  statuses: readonly RuntimeGraph[],
): Promise<Set<string>> {
  if (statuses.length === 0) return new Set();
  const switched = await switchedAt(client, projectId, statuses);
  const sources = [...new Set(statuses.map((status) => status.sourceId))];
  const last = await chRows<{ sourceId: string; last: string }>(
    client,
    ch`SELECT source_id AS sourceId, toString(max(event_time)) AS last FROM trace_events FINAL
      WHERE project_id = ${projectId} AND source_id IN ${sources} AND ${MATCHED_BOOST}
        AND event_time >= ${since}
      GROUP BY sourceId`,
  );
  const lastBySource = new Map(last.map((row) => [row.sourceId, row.last]));
  const out = new Set<string>();
  for (const status of statuses) {
    const at = lastBySource.get(status.sourceId);
    if (at === undefined) continue;
    const bound = switched.get(status) ?? null;
    if (bound === null || at >= bound) out.add(status.graphKey);
  }
  return out;
}

/** `firstBoostFromGraphAt` on ClickHouse, for the status rows on this graph key. */
export async function firstBoostFromGraphAtCh(
  client: ClickHouseClient,
  projectId: string,
  windowStart: Date,
  statuses: readonly RuntimeGraph[],
): Promise<Date | null> {
  const switched = await switchedAt(client, projectId, statuses);
  let first: string | null = null;
  for (const status of statuses) {
    const bound = switched.get(status) ?? null;
    const [row] = await chRows<{ at: string }>(
      client,
      ch`SELECT toString(min(event_time)) AS at FROM trace_events FINAL
        WHERE project_id = ${projectId} AND source_id = ${status.sourceId} AND ${MATCHED_BOOST}
          AND event_time >= ${windowStart}
          AND ${bound === null ? raw("1") : ch`event_time >= toDateTime64(${bound}, 6, 'UTC')`}
        HAVING count() > 0`,
    );
    if (row && (first === null || row.at < first)) first = row.at;
  }
  return fromChDateTimeOrNull(first);
}
