import type { ClickHouseClient } from "@clickhouse/client";
import type { Aggregation, Bucket, Dimension, MeasureId } from "@/lib/contracts/query";
import { and, type ChSql, ch, chRows, join, raw } from "@/lib/platform/clickhouse/read-sql";
import type { QueryScope } from "@/lib/synthesis/metrics/catalog";
import { attr } from "@/lib/synthesis/traces/clickhouse/span-sql";
import { traceFilterCondition } from "@/lib/synthesis/traces/clickhouse/trace-filter-sql";
import { clausesOf } from "@/lib/synthesis/traces/trace-filter-clauses";
import type { TraceFilter } from "@/lib/synthesis/traces/trace-filters";

/**
 * The widget reads of the metric catalog on ClickHouse (ADR-0025, stage 5), each the twin of its
 * Postgres read: the metric form's aggregate (`query.ts#aggregateSql`), the steps of the newest
 * traces (`steps.ts`), the values of a group-by (`groups.ts`) and the located traces of the map
 * (`geography.ts`). They read the tables `traces`, `spans`, `scores`, `scorers` and
 * `trace_tasks`, with FINAL. The caller picks the store (`platform/clickhouse/read-store.ts`).
 */

/** A group of the ClickHouse aggregate: a column of the base rows `b`. */
export interface ChMetricGroup {
  column: ChSql;
  array: boolean;
  label?: ChSql;
  /** It reads the tasks of the trace (`trace_tasks`). */
  tasks?: boolean;
  /** The values a clause of the filter keeps, as `MetricGroup.filtered`. */
  filtered?: (filter: TraceFilter) => readonly string[] | undefined;
}

/** The sources of a metric that live in the telemetry tables. */
export type ChMetricSource = "traces" | "scores";

const TRACE_MEASURES: Partial<Record<MeasureId, { value: string; where?: string }>> = {
  trace_count: { value: "1" },
  error_rate: { value: "if(coalesce(root_error, has_error), 1, 0)" },
  latency: { value: "duration_ms" },
  tokens: { value: "input_tokens + output_tokens" },
  cost: { value: "cost_usd" },
  tool_call_count: { value: "tool_calls", where: "tool_calls IS NOT NULL" },
  step_count: { value: "llm_calls", where: "llm_calls IS NOT NULL" },
  ttft: { value: "ttft_ms", where: "ttft_ms IS NOT NULL" },
};

const SCORE_MEASURES: Partial<Record<MeasureId, { value: string; where?: string }>> = {
  scorer_pass_rate: { value: "if(passed, 1, 0)", where: "passed IS NOT NULL" },
  scorer_average: { value: "value", where: "passed IS NULL" },
  scorer_count: { value: "1" },
};

const AGGREGATES: Record<Aggregation, string> = {
  count: "count()",
  rate: "avg(m)",
  sum: "sum(m)",
  avg: "avg(m)",
  p50: "quantileExactInclusive(0.5)(m)",
  p95: "quantileExactInclusive(0.95)(m)",
};

/** The group of a dimension, as the scorer source group. */
export function chDimensionGroup(dimension: Dimension): ChMetricGroup | undefined {
  switch (dimension) {
    case "model":
      return { column: raw("models"), array: true, filtered: (f) => f.models };
    case "tool":
      return { column: raw("tools"), array: true, filtered: (f) => f.tools };
    case "agent":
      return { column: raw("agents"), array: true, filtered: (f) => f.agents };
    case "service":
      return { column: raw("service_name"), array: false, filtered: (f) => f.services };
    case "environment":
      return { column: raw("environment"), array: false, filtered: (f) => f.environments };
    case "user":
      return { column: raw("end_user_id"), array: false };
    case "session":
      return { column: raw("session_id"), array: false };
    case "task":
      return { column: raw("tasks"), array: true, tasks: true, filtered: (f) => f.tasks };
    case "finish_reason":
      return { column: raw("finish_reason"), array: false };
    case "scorer":
      return { column: raw("scorer_id"), array: false, label: raw("scorer_name") };
  }
}

/** The group of one trace property. */
export function chPropertyGroup(name: string): ChMetricGroup {
  return {
    column: ch`if(mapContains(properties, ${name}), properties[${name}], NULL)`,
    array: false,
    filtered: (filter) => filter.properties?.[name],
  };
}

/** The columns of a trace that a metric reads. */
const TRACE_COLUMNS = [
  "trace_id",
  "started_at",
  "updated_at",
  "models",
  "tools",
  "agents",
  "service_name",
  "environment",
  "end_user_id",
  "session_id",
  "finish_reason",
  "properties",
  "geo_country",
  "geo_region",
  "root_error",
  "has_error",
  "duration_ms",
  "input_tokens",
  "output_tokens",
  "cost_usd",
  "tool_calls",
  "llm_calls",
  "ttft_ms",
  "kept",
] as const;

function traceRows(projectId: string, condition: ChSql | null): ChSql {
  return ch`SELECT ${raw(TRACE_COLUMNS.slice(0, -1).join(", "))}, ${condition ?? raw("true")} AS kept
    FROM traces FINAL WHERE project_id = ${projectId}`;
}

/**
 * Whether a filter keeps a score whose trace has no summary (a trace that is gone): as a score's
 * trace columns are then null, only the clauses that ask for no value hold (`withoutProperties`,
 * `without`), as the RQL view `scores` reads them.
 */
function keepsMissingTrace(filter: TraceFilter): boolean {
  const some = (values: readonly string[] | undefined) =>
    (values ?? []).some((value) => value.trim() !== "");
  const positive = (value: number | undefined) =>
    value !== undefined && Number.isFinite(value) && value > 0;
  const matchesValue =
    some(filter.models) ||
    some(filter.tools) ||
    some(filter.services) ||
    some(filter.environments) ||
    some(filter.agents) ||
    some(filter.mcpServers) ||
    some(filter.users) ||
    some(filter.sessions) ||
    some(filter.tasks) ||
    some(filter.commits) ||
    filter.status !== undefined ||
    positive(filter.minCostUsd) ||
    positive(filter.minTokens) ||
    positive(filter.minDurationMs) ||
    positive(filter.minTtftMs) ||
    Object.values(filter.properties ?? {}).some((values) => some(values));
  return !matchesValue && (filter.and ?? []).every(keepsMissingTrace);
}

/** The base rows `b` of a source: one per trace, or one per score with its trace's columns. */
function baseRows(
  source: ChMetricSource,
  projectId: string,
  filter: TraceFilter,
  condition: ChSql | null,
  withTasks: boolean,
): ChSql {
  const rows =
    source === "traces"
      ? traceRows(projectId, condition)
      : ch`SELECT r.trace_started_at AS trace_started_at, r.scored_at AS scored_at,
            r.scorer_id AS scorer_id, r.value AS value, r.passed AS passed, c.name AS scorer_name,
            ${raw(
              TRACE_COLUMNS.slice(0, -1)
                .map((column) => `s.${column} AS ${column}`)
                .join(", "),
            )},
            if(ifNull(s.trace_id, '') = '', ${raw(keepsMissingTrace(filter) ? "true" : "false")}, s.kept) AS kept
          FROM (SELECT * FROM scores FINAL WHERE project_id = ${projectId}) AS r
          INNER JOIN (SELECT scorer_id, name FROM scorers FINAL WHERE project_id = ${projectId}) AS c
            ON c.scorer_id = r.scorer_id
          LEFT JOIN (${traceRows(projectId, condition)}) AS s ON s.trace_id = r.trace_id`;
  if (!withTasks) return rows;
  return ch`SELECT x.*, tt.tasks AS tasks FROM (${rows}) AS x
    LEFT JOIN (SELECT trace_id, tasks FROM trace_tasks FINAL WHERE project_id = ${projectId}) AS tt
      ON tt.trace_id = x.trace_id`;
}

/**
 * The twin of `aggregateSql`: a measure by groups over the window, one row per bucket and group
 * and one (`bucket` null) per group for the window, the `limit` highest groups.
 */
export function aggregateCh(
  projectId: string,
  {
    source,
    measure,
    aggregation,
    filter,
  }: {
    source: ChMetricSource;
    measure: MeasureId;
    aggregation: Aggregation;
    /** The trace filter of a filterable metric (its clauses and the page's), else empty. */
    filter: TraceFilter;
  },
  scope: QueryScope,
  by: readonly ChMetricGroup[],
  {
    bucket,
    where,
    limit,
    scorerId,
  }: { bucket?: Bucket; where?: ChSql; limit: number; scorerId?: string },
): ChSql {
  const read = (source === "traces" ? TRACE_MEASURES : SCORE_MEASURES)[measure];
  if (!read) throw new Error(`the metric source "${source}" cannot answer "${measure}"`);
  const condition = traceFilterCondition(projectId, filter);
  const withTasks = by.some((group) => group.tasks === true);
  const time = raw(
    source === "traces"
      ? scope.by === "known"
        ? "updated_at"
        : "started_at"
      : scope.by === "known"
        ? "scored_at"
        : "trace_started_at",
  );
  const groups = by.map((group, index) => {
    const name = raw(`g${index}`);
    return {
      arrayJoin: group.array ? ch` ARRAY JOIN arrayDistinct(${group.column}) AS ${name}` : raw(""),
      value: group.array ? name : group.column,
      label: group.label ?? raw("CAST(NULL, 'Nullable(String)')"),
      only: clausesOf(filter).map((clause) => group.filtered?.(clause) ?? []),
    };
  });
  const bucketText = bucket
    ? ch`toNullable(formatDateTime(${raw(bucket === "hour" ? "toStartOfHour" : "toStartOfDay")}(${time}), '%Y-%m-%dT%H:%i:%S.000Z', 'UTC'))`
    : raw("CAST(NULL, 'Nullable(String)')");
  const conditions = and(
    ch`${time} >= ${scope.since}`,
    ch`${time} < ${scope.until}`,
    read.where ? raw(read.where) : undefined,
    where,
    scorerId ? ch`scorer_id = ${scorerId}` : undefined,
    condition ? raw("kept") : undefined,
    ...groups.flatMap(({ value, only }) => [
      ch`${value} IS NOT NULL`,
      ...only
        .filter((names) => names.length > 0)
        .map((names) => ch`${value} IN ${names.map((name) => name.trim())}`),
    ]),
  );
  const grp = ch`[${join(
    groups.map(({ value }) => ch`toString(${value})`),
    ", ",
  )}]`;
  const labels = ch`[${join(
    groups.map(({ label }) => label),
    ", ",
  )}]`;
  const aggregate = raw(`toFloat64(${AGGREGATES[aggregation]})`);
  return ch`
    WITH measured AS (
      SELECT ${groups.length > 0 ? grp : raw("CAST([], 'Array(String)')")} AS grp,
        ${groups.length > 0 ? labels : raw("CAST([], 'Array(Nullable(String))')")} AS labels,
        ${bucketText} AS bucket, ${raw(read.value)} AS m
      FROM (${baseRows(source, projectId, filter, condition, withTasks)}) AS b
        ${join(
          groups.map(({ arrayJoin }) => arrayJoin),
          "",
        )}
      WHERE ${conditions ?? raw("1")}
    ),
    aggregated AS (
      SELECT grp, bucket, max(labels) AS labels, ${aggregate} AS value, count() AS samples
      FROM measured GROUP BY grp, bucket
      ${
        bucket
          ? ch`UNION ALL
      SELECT grp, CAST(NULL, 'Nullable(String)') AS bucket, max(labels) AS labels,
        ${aggregate} AS value, count() AS samples
      FROM measured GROUP BY grp`
          : raw("")
      }
    ),
    top AS (
      SELECT grp, row_number() OVER (ORDER BY value DESC NULLS LAST, grp) AS rank
      FROM aggregated WHERE bucket IS NULL
    )
    SELECT a.grp AS grp, a.labels AS labels, a.bucket AS bucket, a.value AS value,
      a.samples AS samples
    FROM aggregated AS a INNER JOIN top AS t ON t.grp = a.grp
    WHERE t.rank <= ${raw(String(Math.trunc(limit)))}
    ORDER BY t.rank, a.bucket NULLS FIRST`;
}

/** The rows of `aggregateCh`, as `query.ts` reads its own. */
export function aggregateRows(
  client: ClickHouseClient,
  query: ChSql,
): Promise<
  {
    grp: string[];
    labels: (string | null)[];
    bucket: string | null;
    value: number | null;
    samples: number;
  }[]
> {
  return chRows(client, query);
}

/** The traces of the window under `filter`: how many, and how many have `located` (the map). */
export async function countLocatedCh(
  client: ClickHouseClient,
  projectId: string,
  filter: TraceFilter,
  scope: QueryScope,
  country: string | undefined,
): Promise<{ matched: number; located: number }> {
  const condition = traceFilterCondition(projectId, filter);
  const [row] = await chRows<{ matched: number; located: number }>(
    client,
    ch`SELECT count() AS matched, count(${raw(country ? "geo_region" : "geo_country")}) AS located
      FROM traces FINAL
      WHERE ${and(
        ch`project_id = ${projectId}`,
        ch`started_at >= ${scope.since}`,
        ch`started_at < ${scope.until}`,
        country ? ch`geo_country = ${country}` : undefined,
        condition ?? undefined,
      )}`,
  );
  return { matched: Number(row?.matched ?? 0), located: Number(row?.located ?? 0) };
}

/** The group-by of `topGroupValues`: a property, the tasks, the user or the session. */
export type ChGroupValue = { property: string } | "task" | "user" | "session";

/** The twin of `topGroupValues`: the values of the most traces, and how many values there are. */
export async function topGroupValuesCh(
  client: ClickHouseClient,
  projectId: string,
  group: ChGroupValue,
  filter: TraceFilter,
  scope: QueryScope,
  limit: number,
): Promise<{ value: string | null; traces: number; value_count: number }[]> {
  const condition = traceFilterCondition(projectId, filter);
  const time = raw(scope.by === "known" ? "updated_at" : "started_at");
  const value =
    typeof group === "object"
      ? ch`if(mapContains(properties, ${group.property}), properties[${group.property}], NULL)`
      : group === "task"
        ? raw("v")
        : raw(group === "user" ? "end_user_id" : "session_id");
  const from =
    group === "task"
      ? ch`(SELECT s.*, tt.tasks AS tasks FROM traces AS s FINAL
          LEFT JOIN (SELECT trace_id, tasks FROM trace_tasks FINAL WHERE project_id = ${projectId}) AS tt
            ON tt.trace_id = s.trace_id
          WHERE s.project_id = ${projectId}) AS b
        ARRAY JOIN if(empty(tasks), [CAST(NULL, 'Nullable(String)')],
          CAST(arraySort(arrayDistinct(tasks)), 'Array(Nullable(String))')) AS v`
      : ch`traces AS b FINAL`;
  return chRows(
    client,
    ch`WITH counted AS (
        SELECT ${value} AS value, count() AS traces
        FROM ${from}
        WHERE ${and(
          ch`project_id = ${projectId}`,
          ch`${time} >= ${scope.since}`,
          ch`${time} < ${scope.until}`,
          condition ?? undefined,
        )}
        GROUP BY value
      )
      SELECT value, traces, count() OVER () AS value_count
      FROM counted
      ORDER BY traces DESC, value ASC NULLS LAST
      LIMIT ${raw(String(Math.trunc(limit)))}`,
  );
}

/** One step of a trace, before the steps of one trace are put in order. */
export interface ChStepRow {
  trace_id: string;
  /** `YYYY-MM-DD HH:MM:SS.ffffff`, UTC. */
  at: string;
  tie: string;
  kind: string;
  name: string;
  failed: boolean;
  ms: number | null;
}

/** The newest traces of the window under `filter`, and how many match. */
export async function pickTracesCh(
  client: ClickHouseClient,
  projectId: string,
  filter: TraceFilter,
  scope: Pick<QueryScope, "since" | "until">,
  cap: number,
): Promise<{ trace_id: string; started_text: string; matched: number }[]> {
  const condition = traceFilterCondition(projectId, filter);
  return chRows(
    client,
    ch`SELECT trace_id, toString(started_at) AS started_text, count() OVER () AS matched
      FROM traces FINAL
      WHERE ${and(
        ch`project_id = ${projectId}`,
        ch`started_at >= ${scope.since}`,
        ch`started_at < ${scope.until}`,
        condition ?? undefined,
      )}
      ORDER BY started_at DESC, trace_id
      LIMIT ${raw(String(Math.trunc(cap)))}`,
  );
}

/** `TOOL_NAME` of `summary-refresh.ts`. */
const TOOL_NAME = ch`trimBoth(replaceRegexpOne(replaceRegexpOne(
  trimBoth(if(startsWith(name, 'execute_tool '), name,
    coalesce(nullIf(trimBoth(${attr("gen_ai.tool.name")}), ''), name))),
  '^(?:chat|text_completion|generate_content|embeddings|execute_tool|invoke_agent|create_agent)\\s+(\\S.*)$', '\\1'),
  '^tool\\.(.+)$', '\\1'))`;

/** The kinds of step a span can be, each with its rule (`steps.ts#STEPS_OF`). */
const SPAN_STEPS: Record<string, { name: ChSql; where: ChSql; outer?: ChSql }> = {
  // A framework's tool span around its own client span is one call.
  tool: {
    name: TOOL_NAME,
    where: ch`span_class = 'tool' AND ${TOOL_NAME} <> ''`,
    outer: raw("span_class = 'tool'"),
  },
  skill: {
    name: ch`trimBoth(${attr("ratel.skill.name")})`,
    where: ch`trimBoth(${attr("ratel.skill.name")}) <> ''`,
  },
  agent: { name: raw("agent_key"), where: raw("agent_key IS NOT NULL") },
  // A client's span around the server's own is one call.
  mcp_server: {
    name: raw("mcp_server"),
    where: raw("mcp_server IS NOT NULL"),
    outer: raw("mcp_server IS NOT NULL"),
  },
  // A framework's model span around the provider's own is one call.
  model: {
    name: raw("trimBoth(model)"),
    where: raw("span_class = 'llm_call' AND trimBoth(model) <> ''"),
    outer: raw("span_class = 'llm_call'"),
  },
};

/** The span steps of `traceIds`, the first `perTrace` of each trace by (at, tie, kind). */
export async function spanStepsCh(
  client: ClickHouseClient,
  projectId: string,
  traceIds: readonly string[],
  kinds: readonly string[],
  perTrace: number,
): Promise<ChStepRow[]> {
  const steps = kinds.flatMap((kind) => {
    const rule = SPAN_STEPS[kind];
    if (!rule) return [];
    const spans = ch`(SELECT * FROM spans FINAL
      WHERE project_id = ${projectId} AND trace_id IN ${[...traceIds]})`;
    return [
      ch`SELECT s.trace_id AS trace_id, toString(s.started_at) AS at, s.span_id AS tie,
          ${kind} AS step_kind, ${rule.name} AS step_name, toBool(s.status_code = 2) AS failed, s.duration_ms AS ms
        FROM ${spans} AS s
        ${
          rule.outer
            ? ch`LEFT JOIN (SELECT trace_id, span_id, 1 AS found FROM spans FINAL
                WHERE project_id = ${projectId} AND trace_id IN ${[...traceIds]} AND ${rule.outer}) AS o
                ON o.trace_id = s.trace_id AND o.span_id = s.parent_span_id`
            : raw("")
        }
        WHERE ${rule.where}${rule.outer ? raw(" AND o.found IS NULL") : raw("")}`,
    ];
  });
  if (steps.length === 0 || traceIds.length === 0) return [];
  return chRows(
    client,
    ch`SELECT trace_id, at, tie, step_kind AS kind, step_name AS name, failed, ms
      FROM (${join(steps, " UNION ALL ")})
      ORDER BY trace_id, at, tie, kind
      LIMIT ${raw(String(Math.trunc(perTrace)))} BY trace_id`,
  );
}

/** The first agent of each trace, by its span's start (`step-flow.ts#loadStarts`). */
export async function firstAgentsCh(
  client: ClickHouseClient,
  projectId: string,
  traceIds: readonly string[],
): Promise<{ trace_id: string; name: string }[]> {
  if (traceIds.length === 0) return [];
  return chRows(
    client,
    ch`SELECT trace_id, argMin(agent_key, (started_at, span_id)) AS name
      FROM spans FINAL
      WHERE project_id = ${projectId} AND trace_id IN ${[...traceIds]} AND agent_key IS NOT NULL
      GROUP BY trace_id`,
  );
}

/** The scores of `scorers` on `traceIds` (`views/scorers/funnel.ts`). */
export async function traceScoresCh(
  client: ClickHouseClient,
  projectId: string,
  traceIds: readonly string[],
  scorers: readonly string[],
): Promise<{ trace_id: string; scorer_id: string; value: number; passed: boolean | null }[]> {
  if (traceIds.length === 0 || scorers.length === 0) return [];
  return chRows(
    client,
    ch`SELECT trace_id, scorer_id, value, passed FROM scores FINAL
      WHERE project_id = ${projectId} AND scorer_id IN ${[...scorers]}
        AND trace_id IN ${[...traceIds]}`,
  );
}
