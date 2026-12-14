import type { ClickHouseClient } from "@clickhouse/client";
import {
  all,
  type ChSql,
  ch,
  chRows,
  fromChDateTime,
  or,
  param,
  raw,
} from "@/lib/platform/clickhouse/read-sql";
import type { ListProjectEventsOptions, ProjectEventSummary } from "../events-queries";
import type { TraceFilter } from "../trace-filters";
import { attr, containsText } from "./span-sql";
import type { CommitTraces } from "./trace-filter-sql";
import { traceFilterCondition } from "./trace-filter-sql";

/**
 * The trace reads beyond `queries.ts` on ClickHouse (ADR-0025): the Logs tab, the runs list's
 * tools and asks, the attribute keys of RQL, the facets of the trace filters and trace properties,
 * the tab summaries, and the summary rows the Sessions reads join with the turn ledger. Each
 * reads `spans`, `logs` and `traces` with `FINAL`, so a read sees one row per key and no deleted
 * row. The rows keep the shapes the Postgres reads gave before.
 */

type Db = ClickHouseClient;

/** How many ids one read names: the ids travel as a query parameter. */
const ID_CHUNK = 1_000;

function chunks<T>(values: readonly T[], size = ID_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) out.push(values.slice(i, i + size));
  return out;
}

function strings(values: readonly string[]) {
  return param([...values], "Array(String)");
}

// --- the Logs tab (`listProjectEvents`) --------------------------------------------------------

type LogRow = {
  id: string;
  occurred_at: string;
  event_name: string;
  trace_id: string;
  span_id: string | null;
  service_name: string | null;
  experiment_name: string | null;
  experiment_arm: string | null;
  experiment_role: string | null;
  body: string | null;
  experiment_attrs: string | null;
  attributes: Record<string, string>;
  attrs_truncated: boolean;
};

/** The rows of one page of `listProjectEvents` (`limit + 1`), newest first. */
export async function listProjectEvents(
  db: Db,
  projectId: string,
  options: ListProjectEventsOptions,
  limit: number,
): Promise<ProjectEventSummary[]> {
  const cursor = options.cursor;
  const rows = await chRows<LogRow>(
    db,
    ch`SELECT id, occurred_at, event_name, trace_id, span_id, service_name, experiment_name,
        experiment_arm, experiment_role, body, experiment_attrs, attributes, attrs_truncated
      FROM logs FINAL
      WHERE project_id = ${projectId} AND ${all(
        options.since && ch`occurred_at >= ${options.since}`,
        options.until && ch`occurred_at < ${options.until}`,
        options.eventName !== undefined && containsText(raw("event_name"), options.eventName),
        options.experiment !== undefined &&
          containsText(raw("experiment_name"), options.experiment),
        // A record with no trace is written with an empty trace id.
        options.tracelessOnly && raw("trace_id = ''"),
        cursor &&
          or(
            ch`occurred_at < ${cursor.occurredAt}`,
            ch`occurred_at = ${cursor.occurredAt} AND id < ${cursor.id}`,
          ),
      )}
      ORDER BY occurred_at DESC, id DESC
      LIMIT ${raw(String(limit + 1))}`,
  );
  return rows.map((row) => ({
    id: row.id,
    occurredAt: fromChDateTime(row.occurred_at),
    eventName: row.event_name,
    traceId: row.trace_id === "" ? null : row.trace_id,
    spanId: row.span_id,
    serviceName: row.service_name,
    experimentName: row.experiment_name,
    experimentArm: row.experiment_arm,
    experimentRole: row.experiment_role,
    body: row.body === null ? null : JSON.parse(row.body),
    experimentAttrs: (row.experiment_attrs ? JSON.parse(row.experiment_attrs) : {}) as Record<
      string,
      unknown
    >,
    attributes: attributesOfMap(row.attributes),
    attrsTruncated: row.attrs_truncated,
  }));
}

/**
 * The attributes of a `logs` row from its `Map(String, String)`, which holds a string value as is
 * and another value as its JSON text (`chMap`). A text that is JSON of another type is read back
 * as that value. So a string attribute that reads as a number, a boolean, null, an object or an
 * array comes back as that type: the map does not keep the difference.
 */
export function attributesOfMap(map: Readonly<Record<string, string>>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(map).map(([key, text]) => {
      try {
        const value: unknown = JSON.parse(text);
        return [key, typeof value === "string" ? text : value];
      } catch {
        return [key, text];
      }
    }),
  );
}

// --- the runs list (`run-details.ts`) ----------------------------------------------------------

/** `listRunTools`: each run's tool names, in the order the run first called each. */
export async function listRunToolRows(
  db: Db,
  projectId: string,
  traceIds: readonly string[],
): Promise<{ traceId: string; tool: string }[]> {
  const tool = ch`if(substringUTF8(name, 1, 13) = 'execute_tool ', name,
    coalesce(nullIf(trimBoth(${attr("gen_ai.tool.name")}), ''), name))`;
  const out: { traceId: string; tool: string }[] = [];
  for (const ids of chunks(traceIds)) {
    const rows = await chRows<{ trace_id: string; tool: string }>(
      db,
      ch`SELECT trace_id, tool FROM (
          SELECT trace_id, ${tool} AS tool, min(started_at) AS first_at
          FROM spans FINAL
          WHERE project_id = ${projectId} AND trace_id IN ${strings(ids)} AND span_class = 'tool'
          GROUP BY trace_id, tool)
        ORDER BY trace_id, first_at, tool`,
    );
    for (const row of rows) out.push({ traceId: row.trace_id, tool: row.tool });
  }
  return out;
}

/** The attributes of each run's first model call and of its first root span, by start. */
export interface RunAskSpans {
  modelCalls: Map<string, Record<string, unknown>>;
  roots: Map<string, Record<string, unknown>>;
}

/** `listRunAsks`: the attributes of the spans each run's ask is read from. */
export async function listRunAskSpans(
  db: Db,
  projectId: string,
  traceIds: readonly string[],
): Promise<RunAskSpans> {
  const out: RunAskSpans = { modelCalls: new Map(), roots: new Map() };
  for (const ids of chunks(traceIds)) {
    const rows = await chRows<{
      trace_id: string;
      calls: number;
      call_attributes: string;
      roots: number;
      root_attributes: string;
    }>(
      db,
      ch`SELECT trace_id,
          countIf(span_class = 'llm_call') AS calls,
          argMinIf(attributes_json, tuple(started_at, span_id), span_class = 'llm_call') AS call_attributes,
          countIf(parent_span_id IS NULL) AS roots,
          argMinIf(attributes_json, tuple(started_at, span_id), parent_span_id IS NULL) AS root_attributes
        FROM spans FINAL
        WHERE project_id = ${projectId} AND trace_id IN ${strings(ids)}
        GROUP BY trace_id`,
    );
    for (const row of rows) {
      if (row.calls > 0) out.modelCalls.set(row.trace_id, JSON.parse(row.call_attributes));
      if (row.roots > 0) out.roots.set(row.trace_id, JSON.parse(row.root_attributes));
    }
  }
  return out;
}

// --- the attribute keys of RQL (`attribute-keys.ts`) -------------------------------------------

/** A row of `listAttributeKeys`, as the Postgres read gives it. */
export interface AttributeKeyRow {
  sampled: number;
  key: string | null;
  spans: number | null;
  distinct_values: number | null;
  types: Record<string, number> | null;
  top_values: string[] | null;
}

/**
 * `listAttributeKeys`: the keys of the newest `sampleSpans` spans of the window. The span's
 * `attributes` map holds each value as `attributes ->> key` reads it, so a value is its first
 * `valueChars + 1` characters, and the text `null` (a JSON null) is no value.
 */
export async function listAttributeKeyRows(
  db: Db,
  projectId: string,
  window: { since: Date; until: Date },
  limits: {
    sampleSpans: number;
    keys: number;
    keyChars: number;
    valueChars: number;
    valuesPerKey: number;
  },
): Promise<AttributeKeyRow[]> {
  const inWindow = ch`project_id = ${projectId} AND started_at >= ${window.since}
    AND started_at < ${window.until}`;
  const type = raw(`multiIf(span_class = 'llm_call', 'llm_call', span_class = 'tool', 'tool_call',
    span_class = 'ratel_search', 'search',
    coalesce(operation_name, '') IN ('invoke_agent', 'create_agent'), 'agent_run', 'other')`);
  const [counted, keys] = await Promise.all([
    chRows<{ sampled: number }>(
      db,
      ch`SELECT least(count(), ${raw(String(limits.sampleSpans))}) AS sampled
        FROM spans FINAL WHERE ${inWindow}`,
    ),
    chRows<Omit<AttributeKeyRow, "sampled">>(
      db,
      ch`SELECT key, sum(value_spans) AS spans, countIf(value IS NOT NULL) AS distinct_values,
          sumMap(value_types) AS types,
          arraySlice(arrayMap(x -> tupleElement(x, 2),
            arraySort(x -> tuple(-toInt64(tupleElement(x, 1)), tupleElement(x, 2)),
              groupArrayIf(tuple(value_spans, assumeNotNull(value)), value IS NOT NULL))),
            1, ${raw(String(limits.valuesPerKey))}) AS top_values
        FROM (
          SELECT key, value, sum(pair_spans) AS value_spans,
            sumMap(map(type, pair_spans)) AS value_types
          FROM (
            SELECT type, tupleElement(kv, 1) AS key,
              if(tupleElement(kv, 2) = 'null', NULL,
                substringUTF8(tupleElement(kv, 2), 1, ${raw(String(limits.valueChars + 1))})) AS value,
              count() AS pair_spans
            FROM (
              SELECT ${type} AS type, attributes FROM spans FINAL
              WHERE ${inWindow}
              ORDER BY started_at DESC
              LIMIT ${raw(String(limits.sampleSpans))})
            ARRAY JOIN arrayZip(mapKeys(attributes), mapValues(attributes)) AS kv
            WHERE lengthUTF8(key) <= ${raw(String(limits.keyChars))}
            GROUP BY type, key, value)
          GROUP BY key, value)
        GROUP BY key
        ORDER BY spans DESC, key ASC
        LIMIT ${raw(String(limits.keys + 1))}`,
    ),
  ]);
  const sampled = counted[0]?.sampled ?? 0;
  if (keys.length === 0) {
    return [
      { sampled, key: null, spans: null, distinct_values: null, types: null, top_values: null },
    ];
  }
  return keys.map((row) => ({ ...row, sampled }));
}

// --- the facets of trace properties and trace filters ------------------------------------------

/** `getPropertyFacets`: each name's most frequent values on the window's traces. */
export async function listPropertyFacetRows(
  db: Db,
  projectId: string,
  names: readonly string[],
  window: { since: Date; until?: Date },
  limit: number,
): Promise<{ name: string; value: string; count: number }[]> {
  return chRows(
    db,
    ch`SELECT name, value, count FROM (
        SELECT tupleElement(kv, 1) AS name, tupleElement(kv, 2) AS value, count() AS count
        FROM traces FINAL
        ARRAY JOIN arrayZip(mapKeys(properties), mapValues(properties)) AS kv
        WHERE project_id = ${projectId} AND started_at >= ${window.since}
          AND ${all(window.until && ch`started_at < ${window.until}`)}
          AND tupleElement(kv, 1) IN ${strings(names)}
        GROUP BY name, value)
      ORDER BY name ASC, count DESC, value ASC
      LIMIT ${raw(String(limit))} BY name`,
  );
}

/** A row of the trace filter facets, as `traceFacetsQuery` gives it. */
export interface TraceFacetRow {
  facet: string;
  value: string;
  label?: string | null;
  count: number;
}

/**
 * `getTraceFilterFacets`: each property's values on the window's traces, most traces first, and
 * with `releases` the releases (the `release` property) newest first. The commits come from
 * `commitFacetRows`: `trace_commits` is a Postgres table.
 */
export async function listTraceFacetRows(
  db: Db,
  projectId: string,
  window: { since?: Date; until?: Date },
  limit: number,
  { entities = false, releases = false }: { entities?: boolean; releases?: boolean },
): Promise<TraceFacetRow[]> {
  const where = traceWindow(projectId, window);
  const fromArray = (facet: string, column: string) =>
    ch`SELECT ${facet} AS facet, v AS value, count() AS count
      FROM traces FINAL ARRAY JOIN ${raw(column)} AS v WHERE ${where} GROUP BY v`;
  const fromColumn = (facet: string, column: string) =>
    ch`SELECT ${facet}, assumeNotNull(${raw(column)}) AS v, count()
      FROM traces FINAL WHERE ${where} AND ${raw(column)} IS NOT NULL GROUP BY v`;
  const parts: ChSql[] = [
    fromArray("model", "models"),
    fromArray("tool", "tools"),
    fromColumn("service", "service_name"),
    fromColumn("environment", "environment"),
    ...(entities ? [fromArray("agent", "agents"), fromArray("server", "mcp_servers")] : []),
  ];
  const [facets, versions] = await Promise.all([
    chRows<TraceFacetRow>(
      db,
      ch`SELECT facet, value, count FROM (${unionAll(parts)})
        ORDER BY facet ASC, count DESC, value ASC
        LIMIT ${raw(String(limit))} BY facet`,
    ),
    releases
      ? chRows<{ value: string; count: number }>(
          db,
          ch`SELECT value, count FROM (
              SELECT properties['release'] AS value, count() AS count, max(started_at) AS latest
              FROM traces FINAL
              WHERE ${where} AND mapContains(properties, 'release')
              GROUP BY value)
            ORDER BY latest DESC, value ASC
            LIMIT ${raw(String(limit))}`,
        )
      : Promise.resolve([]),
  ]);
  return [
    ...facets,
    ...versions.map((row) => ({
      facet: "release",
      value: row.value,
      label: null,
      count: row.count,
    })),
  ];
}

/**
 * The commit facet of `getTraceFilterFacets`: the project's `trace_commits` rows (read from
 * Postgres by the caller), counted on the window's traces, newest first by their latest trace. A
 * commit's label is its tag (`ref`).
 */
export async function commitFacetRows(
  db: Db,
  projectId: string,
  window: { since?: Date; until?: Date },
  limit: number,
  commits: readonly { traceId: string; sha: string; ref: string | null }[],
): Promise<TraceFacetRow[]> {
  const startedAt = new Map<string, Date>();
  for (const ids of chunks([...new Set(commits.map((row) => row.traceId))])) {
    const rows = await chRows<{ trace_id: string; started_at: string }>(
      db,
      ch`SELECT trace_id, started_at FROM traces FINAL
        WHERE ${traceWindow(projectId, window)} AND trace_id IN ${strings(ids)}`,
    );
    for (const row of rows) startedAt.set(row.trace_id, fromChDateTime(row.started_at));
  }
  const bySha = new Map<string, { count: number; ref: string | null; latest: number }>();
  for (const row of commits) {
    const at = startedAt.get(row.traceId);
    if (!at) continue;
    const seen = bySha.get(row.sha) ?? { count: 0, ref: null, latest: -Infinity };
    bySha.set(row.sha, {
      count: seen.count + 1,
      ref: maxText(seen.ref, row.ref),
      latest: Math.max(seen.latest, at.getTime()),
    });
  }
  return [...bySha.entries()]
    .sort(([a, x], [b, y]) => y.latest - x.latest || byBytes(a, b))
    .slice(0, limit)
    .map(([sha, row]) => ({ facet: "commit", value: sha, label: row.ref, count: row.count }));
}

/** The larger text, as Postgres `max` of text in the "C" order; null when both are. */
function maxText(left: string | null, right: string | null): string | null {
  if (left === null) return right;
  if (right === null) return left;
  return byBytes(left, right) >= 0 ? left : right;
}

/** Texts in byte order (Postgres `collate "C"`, ClickHouse's own order). */
function byBytes(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

function traceWindow(projectId: string, window: { since?: Date; until?: Date }): ChSql {
  return ch`project_id = ${projectId} AND ${all(
    window.since && ch`started_at >= ${window.since}`,
    window.until && ch`started_at < ${window.until}`,
  )}`;
}

function unionAll(parts: readonly ChSql[]): ChSql {
  return parts.slice(1).reduce((joined, part) => ch`${joined} UNION ALL ${part}`, parts[0]);
}

/** The ids of the project's traces that match a trace filter (`traceFilterCondition`). */
export async function matchingTraceIds(
  db: Db,
  projectId: string,
  filter: TraceFilter,
  commitTraces: CommitTraces,
): Promise<string[]> {
  const condition = traceFilterCondition(projectId, filter, commitTraces);
  const rows = await chRows<{ trace_id: string }>(
    db,
    ch`SELECT trace_id FROM traces FINAL WHERE project_id = ${projectId} AND ${all(condition)}`,
  );
  return rows.map((row) => row.trace_id);
}

// --- the tab summaries (`traces-sessions/tab-aggregates.ts`) ------------------------------------

/** Spans that started in the window, per OTel span kind, most spans first. */
export async function countSpanKinds(
  db: Db,
  projectId: string,
  window: { since: Date; until: Date },
): Promise<{ kind: number; count: number }[]> {
  return chRows(
    db,
    ch`SELECT kind, count() AS count FROM spans FINAL
      WHERE project_id = ${projectId} AND started_at >= ${window.since} AND started_at < ${window.until}
      GROUP BY kind ORDER BY count DESC, kind ASC`,
  );
}

/** Log records that occurred in the window: per severity, and per day (or hour). */
export async function logsAggregate(
  db: Db,
  projectId: string,
  window: { since: Date; until: Date; volumeBucket?: "day" | "hour" },
  errorSeverities: { from: number; to: number },
): Promise<{
  severities: { severityNumber: number; count: number }[];
  volume: { day: string; hour?: number; count: number; errorCount: number }[];
}> {
  const where = ch`project_id = ${projectId} AND occurred_at >= ${window.since}
    AND occurred_at < ${window.until}`;
  const hourly = window.volumeBucket === "hour";
  const [severities, volume] = await Promise.all([
    chRows<{ severityNumber: number; count: number }>(
      db,
      ch`SELECT severity_number AS severityNumber, count() AS count FROM logs FINAL
        WHERE ${where} GROUP BY severity_number ORDER BY severity_number`,
    ),
    chRows<{ day: string; hour?: number; count: number; errorCount: number }>(
      db,
      ch`SELECT formatDateTime(occurred_at, '%F', 'UTC') AS day,
          ${hourly ? raw("toHour(occurred_at, 'UTC') AS hour,") : raw("")}
          count() AS count,
          countIf(severity_number BETWEEN ${errorSeverities.from} AND ${errorSeverities.to}) AS errorCount
        FROM logs FINAL WHERE ${where}
        GROUP BY day${hourly ? raw(", hour") : raw("")} ORDER BY day${hourly ? raw(", hour") : raw("")}`,
    ),
  ]);
  return { severities, volume };
}

// --- the summary rows of the Sessions reads -----------------------------------------------------

/** The columns of an `otel_trace_summaries` row that the Sessions reads take. */
export interface TraceSummaryRow {
  trace_id: string;
  /** ISO text with microseconds, so Postgres orders two traces as it orders their summaries. */
  started_at: string;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  run_failed: boolean | null;
  root_error: boolean | null;
}

/** The `traces` rows of these traces; a trace with no row is left out. */
export async function traceSummaryRows(
  db: Db,
  projectId: string,
  traceIds: readonly string[],
): Promise<TraceSummaryRow[]> {
  const out: TraceSummaryRow[] = [];
  for (const ids of chunks([...new Set(traceIds)])) {
    const rows = await chRows<TraceSummaryRow>(
      db,
      ch`SELECT trace_id, started_at, input_tokens, output_tokens, cost_usd, run_failed, root_error
        FROM traces FINAL
        WHERE project_id = ${projectId} AND trace_id IN ${strings(ids)}`,
    );
    for (const row of rows) out.push({ ...row, started_at: isoMicros(row.started_at) });
  }
  return out;
}

/** The cost of each trace's spans; a trace with no priced span has a null cost. */
export async function traceSpanCosts(
  db: Db,
  projectId: string,
  traceIds: readonly string[],
): Promise<{ trace_id: string; cost: number | null }[]> {
  const out: { trace_id: string; cost: number | null }[] = [];
  for (const ids of chunks([...new Set(traceIds)])) {
    out.push(
      ...(await chRows<{ trace_id: string; cost: number | null }>(
        db,
        ch`SELECT trace_id, sum(cost_usd) AS cost FROM spans FINAL
          WHERE project_id = ${projectId} AND trace_id IN ${strings(ids)}
          GROUP BY trace_id`,
      )),
    );
  }
  return out;
}

/** A ClickHouse `DateTime64(6)` text as ISO text with its microseconds. */
function isoMicros(value: string): string {
  return `${value.replace(" ", "T")}Z`;
}
