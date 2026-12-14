import type { ClickHouseClient } from "@clickhouse/client";
import { and, eq, gte, lt, type SQL, sql } from "drizzle-orm";
import { otelLogs, otelSpans } from "@/lib/ingest/otlp/schema";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import * as fromClickHouse from "@/lib/synthesis/traces/clickhouse/readers";
import { stepEventsOfIds } from "@/lib/synthesis/traces/clickhouse/step-events";
import {
  getSpanAggregates,
  type TraceQueriesDb,
  type TraceVolumeOptions,
  type TraceWindow,
} from "@/lib/synthesis/traces/queries";
import { isOneOf, unsweptTraces } from "@/lib/synthesis/traces/summary-gaps";
import {
  lastRunCte,
  sessionFailedByLastRunSql,
  summaryRowsRelation,
} from "@/lib/synthesis/traces/v2/session-status-sql";
import type { VolumePoint } from "@/lib/synthesis/traces/v2/volume";
import type { SessionsDb } from "./cursor";

/**
 * The aggregates behind the summary inside each Traces tab (RC-331). Each
 * reads one project and one window, in the tab's own unit: sessions, spans
 * or log records.
 *
 * Sessions count as the Sessions list counts them (RC-752): a session with a
 * real session id (a turn keyed by its own trace id has none), open or
 * closed, by its last turn's end. A trace in a session's turn (by its `otlp:`
 * key or by its steps' events, as an MCP `otlp-run:` turn holds one trace per
 * tool call) is part of that session and never a run of its own. A session is
 * failed when its last run failed (RAT-2130, `session-status-sql.ts`), as
 * the list reads it. PRIVACY: ids, counts, times and costs only.
 */

export type TabAggregateOptions = TraceWindow & TraceVolumeOptions;

export interface SessionsAggregate {
  count: number;
  failed: number;
  p50DurationMs: number | null;
  costUsd: number;
  volume: VolumePoint[];
}

export interface SpansAggregate {
  count: number;
  errorCount: number;
  p50DurationMs: number | null;
  p95DurationMs: number | null;
  /** OTel span kinds (SpanKind numbers), most spans first. */
  kinds: { kind: number; count: number }[];
  volume: VolumePoint[];
}

export interface LogsAggregate {
  count: number;
  /** Records per OTel SeverityNumber. */
  severities: { severityNumber: number; count: number }[];
  /** Volume; `errorCount` is error and fatal records. */
  volume: VolumePoint[];
}

const OTLP_KEY = "otlp:";
/** OTel SeverityNumber of ERROR; ERROR and FATAL run to 24. */
const ERROR_SEVERITY = 17;
const MAX_SEVERITY = 24;

/**
 * Sessions whose last activity falls in the window, by the Sessions list's
 * rule (`sessions-list.ts`): open or closed, with a real session id.
 *
 * Run it with `nestedLoops: false` (`withStatementTimeout`): its joins are as large as the window.
 */
export async function getSessionsAggregate(
  projectId: string,
  options: TabAggregateOptions,
  db: SessionsDb = getDb(),
): Promise<SessionsAggregate> {
  const { since, until } = options;
  const hour =
    options.volumeBucket === "hour"
      ? sql`extract(hour from at at time zone 'UTC')::int`
      : sql`null::int`;
  const inWindow = (column: SQL) =>
    sql`${column} >= ${since.toISOString()}::timestamptz and ${column} < ${until.toISOString()}::timestamptz`;
  const turnsCtes = sql`
    with active as (
      select t.session_id from trace_turns t
      where t.project_id = ${projectId} and t.status = 'closed' and ${inWindow(sql`t.ended_at`)} and t.turn_key <> ${OTLP_KEY} || t.session_id
      union
      select t.session_id from trace_turns t
      where t.project_id = ${projectId} and t.status = 'open' and ${inWindow(sql`t.ended_at`)} and t.turn_key <> ${OTLP_KEY} || t.session_id
    ),
    turns as (
      select t.id, t.session_id, t.turn_key, t.started_at, t.ended_at, t.error_count
      from trace_turns t join active a on a.session_id = t.session_id
      where t.project_id = ${projectId}
    )`;
  // On ClickHouse, the events of the window's sessions' steps come from ClickHouse.
  const clickHouse = await telemetryReadClient();
  const events = await stepEventsOfIds(
    clickHouse,
    projectId,
    sql`${turnsCtes} select st.trace_event_id as id from turns u
      join trace_turn_steps st on st.project_id = ${projectId} and st.turn_id = u.id
      where u.turn_key not like ${`${OTLP_KEY}%`}`,
    db,
  );
  const sessionTraces = sql`${turnsCtes},
    session_traces as (
      select u.session_id, substr(u.turn_key, ${OTLP_KEY.length + 1}) as trace_id from turns u where u.turn_key like ${`${OTLP_KEY}%`}
      union
      select u.session_id, e.trace_id from turns u
      join trace_turn_steps st on st.project_id = ${projectId} and st.turn_id = u.id
      join ${events} e on e.project_id = st.project_id and e.id = st.trace_event_id
      where e.trace_id is not null
        -- The steps of an otlp: turn carry the trace of its key (rule 4 of ledger/turns/segment.ts).
        and u.turn_key not like ${`${OTLP_KEY}%`}
    ),
    -- One array of the sessions' traces, read by trace id: a join, which runs without nested
    -- loops here, reads the summaries of the whole project.
    session_trace_ids as (
      select array_agg(distinct trace_id) as ids from session_traces
    )`;
  // On ClickHouse: the sessions' trace ids from the ledger, then their summary rows and their
  // spans' cost from ClickHouse, joined in Postgres as the rows of `otel_trace_summaries` are.
  const summaries = clickHouse
    ? await clickHouseSessionSummaries(clickHouse, projectId, sessionTraces, db)
    : null;
  const unswept = summaries ? [] : await unsweptTraces(projectId, db);
  const result = await db.execute(sql`
    ${sessionTraces},
    session_summaries as (
      ${
        summaries
          ? sql`select * from ${summaries.rows} s`
          : sql`select s.project_id, s.trace_id, s.started_at, s.cost_usd, s.run_failed, s.root_error
      from otel_trace_summaries s
      where s.project_id = ${projectId}
        and s.trace_id = any((select ids from session_trace_ids)::text[])`
      }
    ),
    ${
      summaries
        ? sql`trace_costs as (select * from ${summaries.costs} c),
    session_costs as (
      select r.session_id, sum(c.cost) as cost
      from session_traces r join trace_costs c on c.trace_id = r.trace_id
      group by r.session_id
    )`
        : sessionCostsCte("session_costs", projectId, "session_traces", unswept)
    },
    ${lastRunCte("last_run", projectId, "session_traces", "session_summaries")},
    sessions as (
      select u.session_id, max(u.ended_at) as at,
        extract(epoch from max(u.ended_at) - min(u.started_at))::float8 * 1000 as duration_ms,
        ${sessionFailedByLastRunSql("u", "l")} as failed
      from turns u
      left join last_run l on l.session_id = u.session_id
      group by u.session_id
    ),
    items as (
      select s.at, s.duration_ms, s.failed, coalesce(p.cost, 0) as cost
      from sessions s left join session_costs p on p.session_id = s.session_id
      where ${inWindow(sql`s.at`)}
    )
    select
      (select count(*)::int from items) as count,
      (select (count(*) filter (where failed))::int from items) as failed,
      (select percentile_cont(0.5) within group (order by greatest(duration_ms, 0))::float8 from items) as p50,
      (select coalesce(sum(cost), 0)::float8 from items) as cost,
      (select coalesce(json_agg(v order by v.day, v.hour), '[]'::json) from (
        select to_char(date_trunc('day', at at time zone 'UTC'), 'YYYY-MM-DD') as day, ${hour} as hour,
          count(*)::int as count, (count(*) filter (where failed))::int as error_count
        from items group by 1, 2
      ) v) as volume`);
  const row = rowsOf<{
    count: number;
    failed: number;
    p50: number | null;
    cost: number;
    volume: unknown;
  }>(result)[0];
  return {
    count: Number(row?.count ?? 0),
    failed: Number(row?.failed ?? 0),
    p50DurationMs: row?.p50 == null ? null : Number(row.p50),
    costUsd: Number(row?.cost ?? 0),
    volume: volumePoints(row?.volume),
  };
}

/**
 * The summary rows and the spans' cost of the sessions' traces (`sessionTraces`, the CTEs up to
 * `session_trace_ids`) from ClickHouse, as relations for the Postgres query. The cost of a trace
 * is the sum of its spans' cost, which is what its summary holds once the sweep has folded it in.
 */
async function clickHouseSessionSummaries(
  clickHouse: ClickHouseClient,
  projectId: string,
  sessionTraces: SQL,
  db: SessionsDb,
): Promise<{ rows: SQL; costs: SQL }> {
  const traceIds = rowsOf<{ trace_id: string }>(
    await db.execute(sql`${sessionTraces} select distinct trace_id from session_traces`),
  ).map((row) => row.trace_id);
  const [rows, costs] = await Promise.all([
    fromClickHouse.traceSummaryRows(clickHouse, projectId, traceIds),
    fromClickHouse.traceSpanCosts(clickHouse, projectId, traceIds),
  ]);
  return {
    rows: summaryRowsRelation(projectId, rows),
    costs: sql`(select x.* from jsonb_to_recordset(${JSON.stringify(costs)}::jsonb)
      as x(trace_id text, cost numeric))`,
  };
}

/** Spans that started in the window: totals, kinds and volume. */
export async function getSpansAggregate(
  projectId: string,
  options: TabAggregateOptions,
  db: TraceQueriesDb = getDb(),
): Promise<SpansAggregate> {
  const count = sql<number>`count(*)::int`;
  const clickHouse = await telemetryReadClient();
  const [totals, kinds] = await Promise.all([
    getSpanAggregates(
      projectId,
      { since: options.since, until: options.until, volumeBucket: options.volumeBucket },
      db,
    ),
    clickHouse
      ? fromClickHouse.countSpanKinds(clickHouse, projectId, options)
      : db
          .select({ kind: otelSpans.kind, count })
          .from(otelSpans)
          .where(
            and(
              eq(otelSpans.projectId, projectId),
              gte(otelSpans.startedAt, options.since),
              lt(otelSpans.startedAt, options.until),
            ),
          )
          .groupBy(otelSpans.kind)
          .orderBy(sql`count(*) desc`, otelSpans.kind),
  ]);
  return {
    count: totals.count,
    errorCount: totals.errorCount,
    p50DurationMs: totals.p50DurationMs,
    p95DurationMs: totals.p95DurationMs,
    kinds,
    volume: totals.volume,
  };
}

/** Log records that occurred in the window: severities and volume. */
export async function getLogsAggregate(
  projectId: string,
  options: TabAggregateOptions,
  db: TraceQueriesDb = getDb(),
): Promise<LogsAggregate> {
  const clickHouse = await telemetryReadClient();
  if (clickHouse) {
    const { severities, volume } = await fromClickHouse.logsAggregate(
      clickHouse,
      projectId,
      options,
      { from: ERROR_SEVERITY, to: MAX_SEVERITY },
    );
    return { count: severities.reduce((total, row) => total + row.count, 0), severities, volume };
  }
  const inWindow = and(
    gte(otelLogs.occurredAt, options.since),
    lt(otelLogs.occurredAt, options.until),
  );
  const count = sql<number>`count(*)::int`;
  const errorCount = sql<number>`(count(*) filter (where ${otelLogs.severityNumber} between ${ERROR_SEVERITY} and ${MAX_SEVERITY}))::int`;
  const day = sql<string>`to_char(date_trunc('day', ${otelLogs.occurredAt} at time zone 'UTC'), 'YYYY-MM-DD')`;
  const hour = sql<number>`extract(hour from ${otelLogs.occurredAt} at time zone 'UTC')::int`;
  const [severities, volume] = await Promise.all([
    db
      .select({ severityNumber: otelLogs.severityNumber, count })
      .from(otelLogs)
      .where(and(eq(otelLogs.projectId, projectId), inWindow))
      .groupBy(otelLogs.severityNumber)
      .orderBy(otelLogs.severityNumber),
    options.volumeBucket === "hour"
      ? db
          .select({ day, hour, count, errorCount })
          .from(otelLogs)
          .where(and(eq(otelLogs.projectId, projectId), inWindow))
          .groupBy(day, hour)
          .orderBy(day, hour)
      : db
          .select({ day, count, errorCount })
          .from(otelLogs)
          .where(and(eq(otelLogs.projectId, projectId), inWindow))
          .groupBy(day)
          .orderBy(day),
  ]);
  return { count: severities.reduce((total, row) => total + row.count, 0), severities, volume };
}

/**
 * `<name> (session_id, cost)`: the cost of every span of a session's traces (`sessionTraces`). A
 * trace's cost is in its summary. A trace of `unswept` is read from its spans, and every trace is
 * when `unswept` is null (the sweep is far behind). A swept trace always has a summary: only the
 * retention job deletes one, after the trace's last span expired.
 */
function sessionCostsCte(
  name: string,
  projectId: string,
  sessionTraces: string,
  unswept: readonly string[] | null,
): SQL {
  const spanCosts = (
    traceIds: SQL,
  ) => sql`select o.trace_id, sum(o.cost_usd) as cost from otel_spans o
        where o.project_id = ${projectId} and ${traceIds}
        group by o.trace_id`;
  const costs = unswept
    ? sql`select s.trace_id, s.cost_usd as cost from session_summaries s
        where not (${isOneOf(sql`s.trace_id`, unswept)})
        union all
        ${spanCosts(isOneOf(sql`o.trace_id`, unswept))}`
    : spanCosts(sql`o.trace_id = any((select ids from session_trace_ids)::text[])`);
  return sql`trace_costs as (
        ${costs}
    ),
    ${sql.raw(name)} as (
      select r.session_id, sum(c.cost) as cost
      from ${sql.raw(sessionTraces)} r join trace_costs c on c.trace_id = r.trace_id
      group by r.session_id
    )`;
}

function volumePoints(value: unknown): VolumePoint[] {
  const rows = (typeof value === "string" ? JSON.parse(value) : (value ?? [])) as {
    day: string;
    hour: number | null;
    count: number;
    error_count: number;
  }[];
  return rows.map((row) => ({
    day: row.day,
    ...(row.hour === null ? {} : { hour: Number(row.hour) }),
    count: Number(row.count),
    errorCount: Number(row.error_count),
  }));
}

function rowsOf<Row>(result: unknown): Row[] {
  return ((result as { rows?: Row[] }).rows ?? (result as Row[])) as Row[];
}
