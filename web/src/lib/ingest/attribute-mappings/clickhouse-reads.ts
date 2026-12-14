import type { ClickHouseClient } from "@clickhouse/client";
import type { DecisionSpan } from "@/lib/ingest/decisions/decision";
import { ch, chRows, fromChDateTime, raw } from "@/lib/platform/clickhouse/read-sql";
import { MASK, type PreviewTrace } from "./preview";

/**
 * The reads of the attribute-mapping previews on ClickHouse: with `telemetry.clickhouse.only`
 * Postgres holds no span (`platform/clickhouse/only.ts`). Each gives what its Postgres query gives.
 * ClickHouse reads the rows; the fold per trace of `previewQuery` is done here, in the same order.
 */

type Window = { from: Date; to: Date };
type Limits = { recentSpans: number; traces: number; spans: number };

/** `tracesQuery` on ClickHouse: the newest traces of the window, from its newest spans. */
export async function recentTraces(
  client: ClickHouseClient,
  projectId: string,
  window: Window,
  limits: Omit<Limits, "spans">,
): Promise<{ traces: string[]; more: boolean }> {
  const [row] = await chRows<{
    traces: string[];
    recent: string | number;
    listed: string | number;
  }>(
    client,
    ch`WITH recent AS (
        SELECT trace_id, started_at FROM spans FINAL
        WHERE project_id = ${projectId} AND is_deleted = 0
          AND started_at >= ${window.from} AND started_at <= ${window.to}
        ORDER BY started_at DESC
        LIMIT ${raw(String(limits.recentSpans + 1))}
      ),
      newest AS (
        SELECT trace_id, max(started_at) AS last FROM recent GROUP BY trace_id
        ORDER BY last DESC LIMIT ${raw(String(limits.traces + 1))}
      )
      SELECT
        (SELECT arraySlice(groupArray(trace_id), 1, ${raw(String(limits.traces))})
          FROM (SELECT trace_id FROM newest ORDER BY last DESC)) AS traces,
        (SELECT count() FROM recent) AS recent,
        (SELECT count() FROM newest) AS listed`,
  );
  return {
    traces: row?.traces ?? [],
    more: Number(row?.recent ?? 0) > limits.recentSpans || Number(row?.listed ?? 0) > limits.traces,
  };
}

/** The scalar types of `jsonb_typeof` ('string', 'number', 'boolean') as `JSONType` names them. */
const SCALAR = raw("('String', 'Int64', 'UInt64', 'Double', 'Bool')");

/** `previewQuery` on ClickHouse: one row per trace of the sample, and whether it is a sample. */
export async function previewRows(
  client: ClickHouseClient,
  projectId: string,
  keys: readonly string[],
  window: Window,
  limits: Limits,
): Promise<{ rows: PreviewTrace[]; sampled: boolean }> {
  const { traces, more } = await recentTraces(client, projectId, window, limits);
  if (traces.length === 0) return { rows: [], sampled: more };
  const spans = await chRows<{
    traceId: string;
    root: number;
    sessionId: string | null;
    sessionKeyRank: number | null;
    values: (string | null)[];
  }>(
    client,
    ch`SELECT trace_id AS traceId, parent_span_id IS NULL AS root, session_id AS sessionId,
        session_key_rank AS sessionKeyRank,
        arrayMap(k -> if(JSONType(attributes_json, k) IN ${SCALAR}, attributes[k], NULL),
          ${[...keys, ""]}) AS values
      FROM spans FINAL
      WHERE project_id = ${projectId} AND is_deleted = 0 AND trace_id IN ${traces}
      ORDER BY trace_id, root DESC, started_at, span_id
      LIMIT ${raw(String(limits.spans + 1))}`,
  );
  const mask = new RegExp(MASK);
  const byTrace = new Map<string, typeof spans>();
  for (const span of spans) {
    const list = byTrace.get(span.traceId) ?? [];
    list.push(span);
    byTrace.set(span.traceId, list);
  }
  const rows = [...byTrace.values()].map((list): PreviewTrace => {
    // Per span, as the lateral join: the ranks of the keys it has, and the value of the first.
    const read = list.map((span) => {
      const ranks: number[] = [];
      let value: string | null = null;
      // The last value is the empty key that keeps the list typed as text: not a key of the mapping.
      span.values.slice(0, keys.length).forEach((text, rank) => {
        if (text === null) return;
        const trimmed = text.replace(/^ +| +$/g, "");
        if (trimmed === "") return;
        ranks.push(rank);
        value ??= Array.from(trimmed).slice(0, 256).join("");
      });
      return { span, ranks, rank: ranks[0] ?? null, value };
    });
    const ranked = read.filter((item) => item.rank !== null);
    const best = ranked.length ? Math.min(...ranked.map((item) => item.rank as number)) : null;
    const chosen = read.filter((item) => item.rank === best && best !== null);
    const mapped = chosen[0]?.value ?? null;
    // `nulls last`, then the canonical order the rows already have (a stable sort keeps it).
    const sessions = list
      .filter((span) => span.sessionId !== null)
      .sort((a, b) => (a.sessionKeyRank ?? Infinity) - (b.sessionKeyRank ?? Infinity));
    return {
      mapped,
      masked: mapped !== null && mask.test(mapped),
      values: new Set(chosen.map((item) => item.value)).size,
      seen: keys.map((_, rank) => read.some((item) => item.ranks.includes(rank))),
      current: sessions[0]?.sessionId ?? null,
    };
  });
  return { rows, sampled: more || spans.length > limits.spans };
}

/** `spansQuery` on ClickHouse: the spans that have a key which shows a decision. */
export async function decisionSpans(
  client: ClickHouseClient,
  projectId: string,
  traceIds: readonly string[],
  evidence: readonly string[],
  wanted: readonly string[],
  limit: number,
): Promise<DecisionSpan[]> {
  if (traceIds.length === 0 || evidence.length === 0) return [];
  const rows = await chRows<{
    traceId: string;
    spanId: string;
    parentSpanId: string | null;
    name: string;
    spanClass: string;
    operationName: string | null;
    startedAt: string;
    durationMs: number;
    statusCode: number;
    attributesJson: string;
  }>(
    client,
    ch`SELECT trace_id AS traceId, span_id AS spanId, parent_span_id AS parentSpanId, name,
        span_class AS spanClass, operation_name AS operationName, started_at AS startedAt,
        duration_ms AS durationMs, status_code AS statusCode, attributes_json AS attributesJson
      FROM spans FINAL
      WHERE project_id = ${projectId} AND is_deleted = 0 AND trace_id IN ${[...traceIds]}
        AND arrayExists(k -> JSONHas(attributes_json, k), ${[...evidence]})
      ORDER BY started_at, span_id
      LIMIT ${raw(String(limit))}`,
  );
  const keep = new Set(wanted);
  return rows.map(({ attributesJson, ...row }) => {
    const all = JSON.parse(attributesJson || "{}") as Record<string, unknown>;
    return {
      ...row,
      startedAt: fromChDateTime(row.startedAt),
      durationMs: Number(row.durationMs),
      statusCode: Number(row.statusCode),
      model: null,
      parentTool: null,
      events: null,
      attributes: Object.fromEntries(Object.entries(all).filter(([key]) => keep.has(key))),
    };
  });
}

/** `callsQuery` on ClickHouse: the calls of a tool, by trace. */
export async function toolCallsOf(
  client: ClickHouseClient,
  projectId: string,
  traceIds: readonly string[],
  tool: string,
): Promise<Map<string, number>> {
  if (traceIds.length === 0) return new Map();
  const rows = await chRows<{ traceId: string; calls: string | number }>(
    client,
    ch`SELECT trace_id AS traceId, count() AS calls FROM spans FINAL
      WHERE project_id = ${projectId} AND is_deleted = 0 AND trace_id IN ${[...traceIds]}
        AND span_class = 'tool' AND attributes['gen_ai.tool.name'] = ${tool}
      GROUP BY trace_id`,
  );
  return new Map(rows.map((row) => [row.traceId, Number(row.calls)]));
}
