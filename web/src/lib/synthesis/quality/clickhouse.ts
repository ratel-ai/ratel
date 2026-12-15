import type { ClickHouseClient } from "@clickhouse/client";
import {
  and,
  type ChSql,
  ch,
  chRows,
  fromChDateTime,
  raw,
} from "@/lib/platform/clickhouse/read-sql";

/**
 * The reads of the quality meter and of Quality v2 on ClickHouse (ADR-0025): the twins of the
 * `otel_logs` reads of `queries.ts` and of the `otel_logs` and `otel_spans` reads of
 * `views/quality/queries.ts`. They read the tables `logs` and `spans` with FINAL and give the raw
 * records; the caller reads the attributes out of them as its Postgres read does in SQL. The
 * caller picks the store (`platform/clickhouse/read-store.ts`).
 *
 * The store keeps a few things in another form: a log's `experiment_attrs` as JSON text, its
 * `attributes` as a `Map(String, String)` (a value that is no string as its JSON text), and an
 * empty `trace_id` for a log outside a trace (null in Postgres).
 */

/** One experiment record of `logs`, in the form of an `otel_logs` row. */
export interface ChExperimentLog {
  id: string;
  projectId: string;
  occurredAt: Date;
  experimentName: string | null;
  experimentArm: string | null;
  experimentSelectionId: string | null;
  traceId: string | null;
  experimentAttrs: Record<string, unknown>;
  attributes: Record<string, unknown>;
}

/** Which experiment records to read. Each given field is one condition, joined by AND. */
export interface ChExperimentLogFilter {
  projectId: string;
  eventName: string;
  experimentName?: string;
  /** Only the records of these selections. */
  selectionIds?: readonly string[];
  /** `since <= occurred_at < until`. */
  window?: { since: Date; until: Date };
  /** `occurred_at >= since`, without an end. */
  since?: Date;
  /** Only records with a selection id. */
  withSelection?: boolean;
  /** Only records with a trace. */
  withTrace?: boolean;
  /** Only selections that have no record of this event (`not exists` in Postgres). */
  withoutEvent?: string;
}

type RawLog = Omit<ChExperimentLog, "occurredAt" | "experimentAttrs" | "traceId"> & {
  occurredAt: string;
  traceId: string;
  experimentAttrs: string | null;
};

function conditions(filter: ChExperimentLogFilter): ChSql {
  return (
    and(
      ch`project_id = ${filter.projectId}`,
      ch`event_name = ${filter.eventName}`,
      filter.experimentName !== undefined && ch`experiment_name = ${filter.experimentName}`,
      filter.selectionIds !== undefined &&
        ch`experiment_selection_id IN ${[...filter.selectionIds]}`,
      filter.withSelection && raw("experiment_selection_id IS NOT NULL"),
      filter.withTrace && raw("trace_id <> ''"),
      filter.window && ch`occurred_at >= ${filter.window.since}`,
      filter.window && ch`occurred_at < ${filter.window.until}`,
      filter.since && ch`occurred_at >= ${filter.since}`,
      filter.withoutEvent !== undefined &&
        ch`experiment_selection_id NOT IN (SELECT experiment_selection_id FROM logs FINAL
          WHERE project_id = ${filter.projectId} AND event_name = ${filter.withoutEvent}
            AND experiment_selection_id IS NOT NULL)`,
    ) ?? raw("1")
  );
}

/**
 * The experiment records that `filter` keeps, by (occurred_at, id) in `order`, the first `limit`
 * when it is given. The ids are the uuids of Postgres as text, so they sort the same.
 */
export async function experimentLogsCh(
  client: ClickHouseClient,
  filter: ChExperimentLogFilter,
  order: "asc" | "desc",
  limit?: number,
): Promise<ChExperimentLog[]> {
  if (filter.selectionIds?.length === 0) return [];
  const direction = raw(order === "asc" ? "ASC" : "DESC");
  const rows = await chRows<RawLog>(
    client,
    ch`SELECT id, project_id AS projectId, occurred_at AS occurredAt,
        experiment_name AS experimentName, experiment_arm AS experimentArm,
        experiment_selection_id AS experimentSelectionId, trace_id AS traceId,
        experiment_attrs AS experimentAttrs, attributes
      FROM logs FINAL
      WHERE ${conditions(filter)}
      ORDER BY occurred_at ${direction}, id ${direction}
      ${limit === undefined ? raw("") : raw(`LIMIT ${Math.trunc(limit)}`)}`,
  );
  return rows.map((row) => ({
    ...row,
    occurredAt: fromChDateTime(row.occurredAt),
    traceId: row.traceId === "" ? null : row.traceId,
    experimentAttrs: parseObject(row.experimentAttrs),
  }));
}

/** How many experiment records `filter` keeps. */
export async function countExperimentLogsCh(
  client: ClickHouseClient,
  filter: ChExperimentLogFilter,
): Promise<number> {
  const [row] = await chRows<{ total: number }>(
    client,
    ch`SELECT count() AS total FROM logs FINAL WHERE ${conditions(filter)}`,
  );
  return Number(row?.total ?? 0);
}

/** The experiments with `eventName` records in the window, by count, then name. */
export async function experimentCountsCh(
  client: ClickHouseClient,
  projectId: string,
  eventName: string,
  window: { since: Date; until: Date },
): Promise<{ experimentName: string; comparisonCount: number }[]> {
  const rows = await chRows<{ experimentName: string; comparisonCount: number }>(
    client,
    ch`SELECT experiment_name AS experimentName, count() AS comparisonCount
      FROM logs FINAL
      WHERE project_id = ${projectId} AND event_name = ${eventName}
        AND experiment_name IS NOT NULL
        AND occurred_at >= ${window.since} AND occurred_at < ${window.until}
      GROUP BY experiment_name
      ORDER BY comparisonCount DESC, experimentName ASC`,
  );
  return rows.map((row) => ({ ...row, comparisonCount: Number(row.comparisonCount) }));
}

/** Every project with `eventName` records in the window: its experiments, records and last one. */
export async function projectCountsCh(
  client: ClickHouseClient,
  eventName: string,
  window: { since: Date; until: Date },
): Promise<
  { projectId: string; calibrationCount: number; comparisonCount: number; lastSeenAt: Date }[]
> {
  const rows = await chRows<{
    projectId: string;
    calibrationCount: number;
    comparisonCount: number;
    lastSeenAt: string;
  }>(
    client,
    ch`SELECT project_id AS projectId, uniqExact(experiment_name) AS calibrationCount,
        count() AS comparisonCount, max(occurred_at) AS lastSeenAt
      FROM logs FINAL
      WHERE event_name = ${eventName}
        AND occurred_at >= ${window.since} AND occurred_at < ${window.until}
      GROUP BY project_id
      ORDER BY comparisonCount DESC, projectId ASC`,
  );
  return rows.map((row) => ({
    projectId: row.projectId,
    calibrationCount: Number(row.calibrationCount),
    comparisonCount: Number(row.comparisonCount),
    lastSeenAt: fromChDateTime(row.lastSeenAt),
  }));
}

/** The ones of `traceIds` that have at least one span. */
export async function tracesWithSpansCh(
  client: ClickHouseClient,
  projectId: string,
  traceIds: readonly string[],
): Promise<string[]> {
  if (traceIds.length === 0) return [];
  const rows = await chRows<{ traceId: string }>(
    client,
    ch`SELECT DISTINCT trace_id AS traceId FROM spans FINAL
      WHERE project_id = ${projectId} AND trace_id IN ${[...traceIds]}`,
  );
  return rows.map((row) => row.traceId);
}

function parseObject(text: string | null): Record<string, unknown> {
  if (!text) return {};
  const value: unknown = JSON.parse(text);
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
