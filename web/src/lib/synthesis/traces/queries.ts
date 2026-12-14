import type { ClickHouseClient } from "@clickhouse/client";
import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";
import { getConfig } from "@/config";
import { events, type OtelSpan, otelLogs, otelSpans } from "@/lib/ingest/otlp/schema";
import { OTLP_RAW_PRUNE_BATCH_SIZE, otlpRawRetentionDays } from "@/lib/ingest/otlp-raw/domain";
import { otlpRawExports } from "@/lib/ingest/otlp-raw/schema";
import {
  DEFAULT_SPAN_RETENTION_DAYS,
  defaultSpanRetentionDays,
  spanRetentionDays,
} from "@/lib/jobs/retention";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { notOnHold } from "@/lib/platform/org-hold/sql";
import { otelTraceSummaries } from "@/lib/synthesis/traces/schema";
import type { AgentDimension, AgentDimensionFilters } from "./agent-dimensions";
import * as fromClickHouse from "./clickhouse/queries";
import { commitTracesOf, type TraceFilter } from "./trace-filters";

export type TraceQueriesDb = Pick<ReturnType<typeof getDb>, "select" | "selectDistinctOn">;

export type TraceMaintenanceDb = Pick<ReturnType<typeof getDb>, "delete" | "select">;

export interface PruneExpiredOtelSpansOptions {
  now?: Date;
  retentionDays?: number;
}

export interface PruneExpiredOtelLogsOptions {
  now?: Date;
  retentionDays?: number;
}

export interface PruneExpiredOtlpRawExportsOptions {
  now?: Date;
  retentionDays?: number;
  batchSize?: number;
}

export interface PruneExpiredTraceSummariesOptions {
  now?: Date;
  retentionDays?: number;
}

export interface TraceCursor {
  startedAt: Date;
  traceId: string;
  sortValue?: number;
}

export type SpanScope = "all" | "root";

export interface SpanCursor {
  startedAt: Date;
  id: string;
  sortValue?: number;
}

export interface ListSpansOptions extends TraceFacetFilters, AgentDimensionFilters {
  since?: Date;
  until?: Date;
  scope?: SpanScope;
  name?: string;
  model?: string;
  tool?: string;
  experiment?: string;
  /** Experiment arm. The span filter builder already honours this; it was simply
   * never declared here, so the view layer had no way to pass it through. */
  arm?: string;
  errorOnly?: boolean;
  sort?: RecordSort;
  direction?: SortDirection;
  cursor?: SpanCursor;
  limit?: number;
}

export type TraceFacetKey =
  | "service"
  | "name"
  | "status"
  | "kind"
  | "environment"
  | "model"
  | "tool"
  | "experiment"
  | "arm";

export interface TraceFacetFilters {
  services?: readonly string[];
  names?: readonly string[];
  statuses?: readonly number[];
  kinds?: readonly number[];
  environments?: readonly string[];
  models?: readonly string[];
  experiments?: readonly string[];
  arms?: readonly string[];
  minDurationMs?: number;
  maxDurationMs?: number;
  minTokens?: number;
  maxTokens?: number;
  minCostUsd?: number;
  maxCostUsd?: number;
}

export interface TraceFacetOptions
  extends TraceFacetFilters,
    AgentDimensionFilters,
    RunRuleOptions {
  since?: Date;
  until?: Date;
  scope?: SpanScope;
  name?: string;
  model?: string;
  tool?: string;
  experiment?: string;
  arm?: string;
  errorOnly?: boolean;
}

export interface TraceFacetValue {
  value: string;
  count: number;
  /** What a person reads for an id (a task's name). The value when absent. */
  label?: string;
}

export type TraceFacets = Record<TraceFacetKey, TraceFacetValue[]>;

export interface TraceAggregateVolume {
  day: string;
  /** UTC hour of `day` (0 to 23), present only when hourly volume was asked for. */
  hour?: number;
  count: number;
  errorCount: number;
}

/** Volume granularity for {@link getTraceAggregates}; daily unless asked otherwise. */
export interface TraceVolumeOptions {
  volumeBucket?: "day" | "hour";
}

/** Which failed-run rule a read counts with (RP-1797). */
export interface RunRuleOptions {
  /**
   * The `unifiedRunStatus` switch: a run failed when its root span failed or its last model call
   * failed (`runStatusOf`). Off: when its root span reports an error status.
   */
  unifiedRunStatus?: boolean;
}

export interface TraceAggregateSummary {
  count: number;
  errorCount: number;
  errorRate: number;
  p50DurationMs: number | null;
  p95DurationMs: number | null;
  p99DurationMs: number | null;
  costUsd: number;
  totalTokens: number;
  volume: TraceAggregateVolume[];
  /** Runs with any failed span, recovered from or not. Only with `unifiedRunStatus`. */
  failedSpanCount?: number;
}

export interface SpanSummary {
  id: string;
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: number;
  spanClass: string;
  startedAt: Date;
  durationMs: number;
  statusCode: number;
  serviceName: string | null;
  operationName: string | null;
  model: string | null;
  toolName: string | null;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  /** A model call with tokens and no cost: its model has no price (RC-482). */
  unpriced?: boolean;
  experimentName: string | null;
}

export interface SpanPage {
  items: SpanSummary[];
  hasMore: boolean;
  nextCursor: SpanCursor | null;
}

/** `server`, `command`, `skill` and `agent` are the coding-agent dimensions (AOBS-5). */
export type OperationGroupBy = "name" | "model" | "tool" | AgentDimension;
export type RecordSort = "started" | "duration" | "tokens" | "cost";
export type OperationSort =
  | "key"
  | "count"
  | "errorRate"
  | "p50"
  | "p95"
  | "p99"
  | "cost"
  | "tokens";
export type SortDirection = "asc" | "desc";

export interface ListOperationsOptions extends TraceFacetFilters, AgentDimensionFilters {
  since?: Date;
  until?: Date;
  groupBy?: OperationGroupBy;
  sort?: OperationSort;
  direction?: SortDirection;
  name?: string;
  model?: string;
  tool?: string;
  experiment?: string;
  /** Variant (arm) substring, as the span list filters it. */
  arm?: string;
  /** `root` groups top-level spans only, as the span list does. */
  scope?: SpanScope;
  errorOnly?: boolean;
}

export interface OperationAggregate {
  key: string;
  count: number;
  errorCount: number;
  errorRate: number;
  p50DurationMs: number;
  p95DurationMs: number;
  p99DurationMs: number;
  costUsd: number;
  totalTokens: number;
}

export interface ListTracesOptions extends TraceFacetFilters, RunRuleOptions {
  since?: Date;
  until?: Date;
  rootName?: string;
  spanName?: string;
  model?: string;
  tool?: string;
  /**
   * Keep the runs of one conversation: a span of the run carries this exact `gen_ai.conversation.id`
   * (AOBS-3), or this id under a key of the project's own mapping (ADR-0026).
   */
  conversation?: string;
  errorOnly?: boolean;
  experiment?: string;
  arm?: string;
  sort?: RecordSort;
  direction?: SortDirection;
  cursor?: TraceCursor;
  limit?: number;
  /** RC-505 property filters, matched on the per-trace rollup. */
  traces?: TraceFilter;
  /** The window is of the rollup's start, as in metrics, and not of the spans'. */
  summaryWindow?: boolean;
}

export interface TraceSummary {
  traceId: string;
  rootSpanId: string;
  rootName: string;
  startedAt: Date;
  endedAt: Date;
  durationMs: number;
  statusCode: number;
  serviceName: string | null;
  spanCount: number;
  errorCount: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  /** Model calls with tokens and no cost: their model has no price (RC-482). */
  unpricedCalls?: number;
  experimentName: string | null;
  experimentArm: string | null;
  /** The representative (root) span says the run failed (`rootFailedSql`). */
  rootFailed?: boolean;
  /** The run's last model call ended with an error status (`lastModelCallFailedSql`). */
  lastModelCallFailed?: boolean;
}

export interface TracePage {
  items: TraceSummary[];
  hasMore: boolean;
  nextCursor: TraceCursor | null;
}

export interface TraceSpanLoad {
  spans: OtelSpan[];
  truncated: boolean;
}

export interface TraceLifecycleEvent {
  id: string;
  eventName: string;
  occurredAt: Date;
  spanId: string | null;
  experimentName: string | null;
  experimentArm: string | null;
  experimentRole: string | null;
  experimentSelectionId: string | null;
  experimentAttrs: Record<string, unknown>;
}

export interface TraceWindow {
  since: Date;
  until: Date;
}

export interface TraceKpis {
  traceCount: number;
  errorTraceCount: number;
  errorRate: number;
  averageLatencyMs: number | null;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
}

export interface TraceDailyAggregate {
  day: string;
  traceCount: number;
  errorTraceCount: number;
  averageLatencyMs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
}

export interface TracesIngestDiagnostics {
  hasEvents: boolean;
  hasSpans: boolean;
  latestEventAt: Date | null;
  latestSpanAt: Date | null;
}

/** Zeroed KPIs surfaced when the KPI aggregate is unavailable, so the trace
 * list still renders. `traceCount === 0` hides the KPI band and volume chart. */
export const EMPTY_TRACE_KPIS: TraceKpis = {
  traceCount: 0,
  errorTraceCount: 0,
  errorRate: 0,
  averageLatencyMs: null,
  p50LatencyMs: null,
  p95LatencyMs: null,
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  costUsd: 0,
};

export const EMPTY_TRACE_FACETS: TraceFacets = {
  service: [],
  name: [],
  status: [],
  kind: [],
  environment: [],
  model: [],
  tool: [],
  experiment: [],
  arm: [],
};

export const EMPTY_TRACE_AGGREGATE: TraceAggregateSummary = {
  count: 0,
  errorCount: 0,
  errorRate: 0,
  p50DurationMs: null,
  p95DurationMs: null,
  p99DurationMs: null,
  costUsd: 0,
  totalTokens: 0,
  volume: [],
};

export const TRACE_SPAN_LIMIT = 5_000;
export const DEFAULT_TRACE_PAGE_SIZE = 50;
export const MAX_TRACE_PAGE_SIZE = 100;
export const DEFAULT_SPAN_PAGE_SIZE = 50;
export const MAX_SPAN_PAGE_SIZE = 100;
export const TRACE_FACET_VALUE_LIMIT = 50;
export const OPERATION_AGGREGATE_LIMIT = 200;
/** The days of spans kept with `OTEL_SPAN_RETENTION_DAYS` unset, by edition (`lib/jobs/retention.ts`). */
export const DEFAULT_OTEL_SPAN_RETENTION_DAYS = DEFAULT_SPAN_RETENTION_DAYS;
export const OTEL_SPAN_PRUNE_BATCH_SIZE = 5_000;
export const OTEL_LOG_PRUNE_BATCH_SIZE = 5_000;
export const TRACE_SUMMARY_PRUNE_BATCH_SIZE = 5_000;
const TRACE_LIFECYCLE_EVENT_NAMES = [
  "ratel.experiment.results",
  "ratel.experiment.comparison",
  "ratel.experiment.skip",
  "ratel.experiment.fallback",
  "ratel.experiment.drop",
  "ratel.experiment.outcome",
] as const;
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1_000;
const MAX_SAFE_RETENTION_DAYS = 100_000_000;

/**
 * List project-scoped traces from representative root spans, then aggregate the
 * selected traces in a second query. Keeping pagination on roots avoids slicing
 * a trace merely because it contains many spans.
 *
 * Representatives are chosen among IN-WINDOW spans only (earliest in-window
 * root, or the earliest in-window span of a trace with no root at all). For a
 * malformed trace straddling the window boundary this surfaces the earliest
 * in-window span rather than hiding the trace because its overall-earliest span
 * precedes the window. The spans are read from ClickHouse (`clickhouse/queries.ts`).
 */
export async function listTraces(
  projectId: string,
  options: ListTracesOptions = {},
  db: TraceQueriesDb = getDb(),
): Promise<TracePage> {
  const limit = pageSize(options.limit);
  const sort = options.sort ?? "started";
  const { hasMore, pageRoots, aggregateByTrace } = await clickHouseTracePage(
    await telemetryReadClient(),
    projectId,
    { ...options, commitTraces: await commitTracesOf(projectId, options.traces, db) },
    limit,
  );
  if (pageRoots.length === 0) {
    return { items: [], hasMore: false, nextCursor: null };
  }
  const items = pageRoots.map((root): TraceSummary => {
    const aggregate = aggregateByTrace.get(root.traceId);
    const inputTokens = aggregate?.inputTokens ?? 0;
    const outputTokens = aggregate?.outputTokens ?? 0;
    return {
      ...root,
      rootFailed: aggregate?.rootFailed ?? false,
      spanCount: aggregate?.spanCount ?? 0,
      errorCount: aggregate?.errorCount ?? 0,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      costUsd: Number(aggregate?.costUsd ?? 0),
      unpricedCalls: aggregate?.unpricedCalls ?? 0,
      experimentName: aggregate?.experimentName ?? null,
      experimentArm: aggregate?.experimentArm ?? null,
      lastModelCallFailed: aggregate?.lastModelCallFailed ?? false,
    };
  });
  const last = items.at(-1);

  return {
    items,
    hasMore,
    nextCursor:
      hasMore && last
        ? {
            startedAt: last.startedAt,
            traceId: last.traceId,
            ...(sort === "started"
              ? {}
              : {
                  sortValue:
                    sort === "duration"
                      ? last.durationMs
                      : sort === "tokens"
                        ? last.totalTokens
                        : last.costUsd,
                }),
          }
        : null,
  };
}

type TracePageRoot = Omit<
  TraceSummary,
  | "rootFailed"
  | "spanCount"
  | "errorCount"
  | "inputTokens"
  | "outputTokens"
  | "totalTokens"
  | "costUsd"
  | "unpricedCalls"
  | "lastModelCallFailed"
>;

/** The roots of one page of `listTraces` and their numbers: `hasMore` when a root follows the page. */
interface TracePageRows {
  hasMore: boolean;
  pageRoots: TracePageRoot[];
  aggregateByTrace: Map<string, PageAggregate>;
}

interface PageAggregate {
  traceId: string;
  spanCount: number;
  errorCount: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: string | number;
  unpricedCalls: number;
  lastModelCallFailed: boolean;
  experimentName: string | null;
  experimentArm: string | null;
  rootFailed: boolean;
}

/** One page of `listTraces` from ClickHouse: the roots, then the numbers of the page's traces. */
async function clickHouseTracePage(
  clickHouse: ClickHouseClient,
  projectId: string,
  options: ListTracesOptions & fromClickHouse.WithCommitTraces,
  limit: number,
): Promise<TracePageRows> {
  const roots = await fromClickHouse.listTraceRoots(clickHouse, projectId, options, limit);
  const pageRoots = roots.slice(0, limit);
  if (pageRoots.length === 0) return { hasMore: false, pageRoots: [], aggregateByTrace: new Map() };
  const aggregates = await fromClickHouse.tracePageAggregates(
    clickHouse,
    projectId,
    options,
    pageRoots.map(({ traceId }) => traceId),
  );
  const rootFailed = new Map(pageRoots.map((root) => [root.traceId, root.rootFailed]));
  return {
    hasMore: roots.length > limit,
    pageRoots: pageRoots.map(({ rootFailed: _rootFailed, ...root }) => root),
    aggregateByTrace: new Map(
      aggregates.map((aggregate) => [
        aggregate.traceId,
        { ...aggregate, rootFailed: rootFailed.get(aggregate.traceId) ?? false },
      ]),
    ),
  };
}

/** List individual project spans in a stable newest-first cursor frame. */
export async function listSpans(
  projectId: string,
  options: ListSpansOptions = {},
  _db?: TraceQueriesDb,
): Promise<SpanPage> {
  const limit = spanPageSize(options.limit);
  const rows = await fromClickHouse.listSpanRows(
    await telemetryReadClient(),
    projectId,
    options,
    limit,
  );
  return spanPage(rows.slice(0, limit), rows.length > limit, options.sort ?? "started");
}

/** A page of spans with the cursor of its last row. */
function spanPage(items: SpanSummary[], hasMore: boolean, sort: RecordSort): SpanPage {
  const last = items.at(-1);

  return {
    items,
    hasMore,
    nextCursor:
      hasMore && last
        ? {
            startedAt: last.startedAt,
            id: last.id,
            ...(sort === "started"
              ? {}
              : {
                  sortValue:
                    sort === "duration"
                      ? last.durationMs
                      : sort === "tokens"
                        ? last.totalTokens
                        : last.costUsd,
                }),
          }
        : null,
  };
}

const TRACE_FACET_KEYS = [
  "service",
  "name",
  "status",
  "kind",
  "environment",
  "model",
  "tool",
  "experiment",
  "arm",
] as const satisfies readonly TraceFacetKey[];

/**
 * Count span facets after applying the active filter frame. Each dimension
 * ignores its own checkbox selections so alternatives remain discoverable.
 */
export async function getTraceFacets(
  projectId: string,
  options: TraceFacetOptions = {},
  _db?: TraceQueriesDb,
): Promise<TraceFacets> {
  const selected = TRACE_FACET_KEYS.filter((facet) => hasActiveFacetFilter(options, facet));
  const shared = TRACE_FACET_KEYS.filter((facet) => !hasActiveFacetFilter(options, facet));
  const clickHouse = await telemetryReadClient();
  const rows = (
    await Promise.all([
      ...(shared.length > 0
        ? [
            fromClickHouse.countFacetValues(
              clickHouse,
              projectId,
              options,
              shared,
              TRACE_FACET_VALUE_LIMIT,
            ),
          ]
        : []),
      ...selected.map((facet) =>
        fromClickHouse.countFacetValues(
          clickHouse,
          projectId,
          options,
          [facet],
          TRACE_FACET_VALUE_LIMIT,
          facet,
        ),
      ),
    ])
  ).flat();
  const facets = structuredClone(EMPTY_TRACE_FACETS);

  for (const row of rows) {
    if (row.value == null || row.value.trim() === "") continue;
    if (facets[row.facet].length >= TRACE_FACET_VALUE_LIMIT) continue;
    facets[row.facet].push({ value: row.value, count: row.count });
  }

  return facets;
}

/**
 * Span-grain totals for the active workspace filters. Volume is per UTC day,
 * or per UTC hour of each day with `volumeBucket: "hour"`.
 */
export async function getSpanAggregates(
  projectId: string,
  options: TraceFacetOptions & TraceVolumeOptions = {},
  _db?: TraceQueriesDb,
): Promise<TraceAggregateSummary> {
  return fromClickHouse.getSpanAggregates(await telemetryReadClient(), projectId, options);
}

/**
 * Trace-grain totals filtered by root fields and matching child spans. Volume
 * is per UTC day, or per UTC hour of each day with `volumeBucket: "hour"`.
 */
export async function getTraceAggregates(
  projectId: string,
  options: ListTracesOptions & TraceWindow & TraceVolumeOptions & RunRuleOptions,
  db: TraceQueriesDb = getDb(),
): Promise<TraceAggregateSummary> {
  return fromClickHouse.getTraceAggregates(await telemetryReadClient(), projectId, {
    ...options,
    commitTraces: await commitTracesOf(projectId, options.traces, db),
  });
}

/** Aggregate spans by operation, model, or tool with database percentiles. */
export async function listOperations(
  projectId: string,
  options: ListOperationsOptions = {},
  _db?: TraceQueriesDb,
): Promise<OperationAggregate[]> {
  return fromClickHouse.listOperations(
    await telemetryReadClient(),
    projectId,
    options,
    OPERATION_AGGREGATE_LIMIT,
  );
}

/**
 * How many tool spans each tool has in the window: the tool calls that ran.
 * The tool name and the window are those of {@link listOperations} by `tool`,
 * so the two counts agree. This one has no row limit and no percentiles.
 */
export async function countToolCalls(
  projectId: string,
  since: Date,
  until?: Date,
  _db?: TraceQueriesDb,
): Promise<Map<string, number>> {
  return fromClickHouse.countToolCalls(await telemetryReadClient(), projectId, since, until);
}

/**
 * Load one project-scoped trace in deterministic display order.
 *
 * Parent spans normally precede their children because they start first. The
 * span-id tie-break keeps malformed or clock-tied exports stable; tree building
 * remains responsible for hierarchy and orphan handling.
 */
export async function getTraceSpans(
  projectId: string,
  traceId: string,
  _db?: TraceQueriesDb,
): Promise<OtelSpan[]> {
  return (await getTraceSpansWithTruncation(projectId, traceId)).spans;
}

export async function getTraceSpansWithTruncation(
  projectId: string,
  traceId: string,
  _db?: TraceQueriesDb,
): Promise<TraceSpanLoad> {
  const rows = await fromClickHouse.getTraceSpans(
    await telemetryReadClient(),
    projectId,
    traceId,
    TRACE_SPAN_LIMIT + 1,
  );
  return {
    spans: rows.slice(0, TRACE_SPAN_LIMIT),
    truncated: rows.length > TRACE_SPAN_LIMIT,
  };
}

/** List arm-anchored experiment events for one project-scoped trace. */
export async function listTraceLifecycleEvents(
  projectId: string,
  traceId: string,
  _db?: TraceQueriesDb,
): Promise<TraceLifecycleEvent[]> {
  return fromClickHouse.listTraceLifecycleEvents(
    await telemetryReadClient(),
    projectId,
    traceId,
    TRACE_LIFECYCLE_EVENT_NAMES,
  );
}

/** Aggregate trace-level KPIs without weighting traces by their span counts. */
export async function getTraceKpis(
  projectId: string,
  window: TraceWindow & RunRuleOptions,
  _db?: TraceQueriesDb,
): Promise<TraceKpis> {
  return fromClickHouse.getTraceKpis(await telemetryReadClient(), projectId, window);
}

/** Sparse UTC-day aggregates for volume and KPI trend charts. */
export async function getTraceDailyAggregates(
  projectId: string,
  window: TraceWindow,
  _db?: TraceQueriesDb,
): Promise<TraceDailyAggregate[]> {
  return fromClickHouse.getTraceDailyAggregates(await telemetryReadClient(), projectId, window);
}

/**
 * `getTraceKpis` read off the `traces` table (one row per trace) instead of the
 * spans: identical shape, cost bounded by trace count rather than span count,
 * which is what keeps the KPI band renderable on the densest projects.
 *
 * Percentiles stay exact (both reads aggregate exactly one duration per trace).
 * The one behavioral difference is the boundary rule: a summary pins the
 * whole-trace canonical representative, so a window-straddling trace lands in
 * the window that representative belongs to rather than being re-picked per
 * window. Pinned by an integration test.
 */
export async function getTraceKpisFromSummaries(
  projectId: string,
  window: TraceWindow,
  _db?: TraceQueriesDb,
): Promise<TraceKpis> {
  return fromClickHouse.getTraceKpisFromSummaries(await telemetryReadClient(), projectId, window);
}

/** `getTraceDailyAggregates` off the `traces` table. See `getTraceKpisFromSummaries`. */
export async function getTraceDailyAggregatesFromSummaries(
  projectId: string,
  window: TraceWindow,
  _db?: TraceQueriesDb,
): Promise<TraceDailyAggregate[]> {
  return fromClickHouse.getTraceDailyAggregatesFromSummaries(
    await telemetryReadClient(),
    projectId,
    window,
  );
}

/** Explain an empty traces view without evaluating the ingest feature flag. */
export async function getTracesIngestDiagnostics(
  projectId: string,
  db: TraceQueriesDb = getDb(),
): Promise<TracesIngestDiagnostics> {
  const [eventRows, latestSpanAt] = await Promise.all([
    db
      .select({
        latest: sql<
          string | Date | null
        >`max(coalesce(${events.occurredAt}, ${events.receivedAt}))`,
      })
      .from(events)
      .where(eq(events.projectId, projectId)),
    telemetryReadClient().then((clickHouse) => fromClickHouse.latestSpanAt(clickHouse, projectId)),
  ]);
  const latestEventAt = dateOrNull(eventRows[0]?.latest);

  return {
    hasEvents: latestEventAt !== null,
    hasSpans: latestSpanAt !== null,
    latestEventAt,
    latestSpanAt,
  };
}

/**
 * Delete one bounded batch of spans whose server receipt time has expired.
 *
 * `started_at` is producer-controlled and may be skewed or malicious, so it
 * must never determine retention.
 */
export async function pruneExpiredOtelSpans(
  options: PruneExpiredOtelSpansOptions = {},
  db: TraceMaintenanceDb = getDb(),
): Promise<number> {
  const cutoff = new Date(
    (options.now?.getTime() ?? Date.now()) -
      retentionDays(options.retentionDays) * MILLISECONDS_PER_DAY,
  );
  // cross-project: a bounded retention batch over every project (lib/db/tenant-scope.test.ts).
  const expiredIds = db
    .select({ id: otelSpans.id })
    .from(otelSpans)
    .where(and(lt(otelSpans.receivedAt, cutoff), notOnHold(otelSpans.projectId)))
    .orderBy(asc(otelSpans.receivedAt), asc(otelSpans.id))
    .limit(OTEL_SPAN_PRUNE_BATCH_SIZE);
  // clickhouse-write: a retention prune; the ClickHouse retention job deletes the same rows.
  // clickhouse-only: with the setting on, that job alone deletes them; this one finds no row.
  const deleted = await db
    .delete(otelSpans)
    .where(inArray(otelSpans.id, expiredIds))
    .returning({ id: otelSpans.id });

  return deleted.length;
}

/**
 * Delete one bounded batch of logs whose server receipt time has expired.
 *
 * Producer event time may be skewed or malicious, so it must never determine
 * retention.
 */
export async function pruneExpiredOtelLogs(
  options: PruneExpiredOtelLogsOptions = {},
  db: TraceMaintenanceDb = getDb(),
): Promise<number> {
  const cutoff = new Date(
    (options.now?.getTime() ?? Date.now()) -
      logRetentionDays(options.retentionDays) * MILLISECONDS_PER_DAY,
  );
  const expiredIds = db
    .select({ id: otelLogs.id })
    .from(otelLogs)
    .where(and(lt(otelLogs.receivedAt, cutoff), notOnHold(otelLogs.projectId)))
    .orderBy(asc(otelLogs.receivedAt), asc(otelLogs.id))
    .limit(OTEL_LOG_PRUNE_BATCH_SIZE);
  // clickhouse-write: a retention prune; the ClickHouse retention job deletes the same rows.
  // clickhouse-only: with the setting on, that job alone deletes them; this one finds no row.
  const deleted = await db
    .delete(otelLogs)
    .where(inArray(otelLogs.id, expiredIds))
    .returning({ id: otelLogs.id });

  return deleted.length;
}

/**
 * Delete one bounded batch of raw OTLP exports whose server receipt time has
 * expired (`OTLP_RAW_RETENTION_DAYS`, default 30). Rows hold whole request
 * bodies, so the batch is smaller than the span and log batches.
 */
export async function pruneExpiredOtlpRawExports(
  options: PruneExpiredOtlpRawExportsOptions = {},
  db: TraceMaintenanceDb = getDb(),
): Promise<number> {
  const cutoff = new Date(
    (options.now?.getTime() ?? Date.now()) -
      otlpRawRetentionDays(options.retentionDays) * MILLISECONDS_PER_DAY,
  );
  // cross-project: a bounded retention batch over every project (lib/db/tenant-scope.test.ts).
  const expiredIds = db
    .select({ id: otlpRawExports.id })
    .from(otlpRawExports)
    .where(and(lt(otlpRawExports.receivedAt, cutoff), notOnHold(otlpRawExports.projectId)))
    .orderBy(asc(otlpRawExports.receivedAt), asc(otlpRawExports.id))
    .limit(options.batchSize ?? OTLP_RAW_PRUNE_BATCH_SIZE);
  const deleted = await db
    .delete(otlpRawExports)
    .where(inArray(otlpRawExports.id, expiredIds))
    .returning({ id: otlpRawExports.id });

  return deleted.length;
}

/**
 * Delete one bounded batch of trace summaries whose spans have all expired.
 *
 * Keyed on the same server-receipt clock and retention window as
 * `pruneExpiredOtelSpans`, so a summary never outlives the spans it was derived
 * from. Safe to run beside the sweep: the sweep only rebuilds a row when one of
 * that trace's spans is newly received, which a fully-pruned trace has none of.
 */
export async function pruneExpiredTraceSummaries(
  options: PruneExpiredTraceSummariesOptions = {},
  db: TraceMaintenanceDb = getDb(),
): Promise<number> {
  const cutoff = new Date(
    (options.now?.getTime() ?? Date.now()) -
      retentionDays(options.retentionDays) * MILLISECONDS_PER_DAY,
  );
  const expired = db
    .select({
      projectId: otelTraceSummaries.projectId,
      traceId: otelTraceSummaries.traceId,
    })
    .from(otelTraceSummaries)
    .where(
      and(
        lt(otelTraceSummaries.spansMaxReceivedAt, cutoff),
        notOnHold(otelTraceSummaries.projectId),
      ),
    )
    .orderBy(
      asc(otelTraceSummaries.spansMaxReceivedAt),
      asc(otelTraceSummaries.projectId),
      asc(otelTraceSummaries.traceId),
    )
    .limit(TRACE_SUMMARY_PRUNE_BATCH_SIZE);
  // clickhouse-write: a retention prune; the ClickHouse retention job deletes the same rows.
  // clickhouse-only: with the setting on, that job alone deletes them; this one finds no row.
  const deleted = await db
    .delete(otelTraceSummaries)
    // Composite key, so the batch is matched row-wise rather than by an id list.
    .where(sql`(${otelTraceSummaries.projectId}, ${otelTraceSummaries.traceId}) in (${expired})`)
    .returning({ traceId: otelTraceSummaries.traceId });

  return deleted.length;
}

function dateOrNull(value: Date | string | null | undefined): Date | null {
  if (value == null) return null;
  return value instanceof Date ? value : new Date(value);
}

function hasActiveFacetFilter(options: TraceFacetOptions, facet: TraceFacetKey): boolean {
  switch (facet) {
    case "service":
      return Boolean(options.services?.length);
    case "name":
      return Boolean(options.names?.length);
    case "status":
      return Boolean(options.statuses?.length);
    case "kind":
      return Boolean(options.kinds?.length);
    case "environment":
      return Boolean(options.environments?.length);
    case "model":
      return Boolean(options.models?.length);
    case "tool":
      return Boolean(options.tool);
    case "experiment":
      return Boolean(options.experiments?.length);
    case "arm":
      return Boolean(options.arms?.length);
  }
}

function pageSize(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return DEFAULT_TRACE_PAGE_SIZE;
  }
  return Math.min(MAX_TRACE_PAGE_SIZE, Math.max(1, Math.trunc(limit)));
}

function spanPageSize(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return DEFAULT_SPAN_PAGE_SIZE;
  }
  return Math.min(MAX_SPAN_PAGE_SIZE, Math.max(1, Math.trunc(limit)));
}

/** `otel.spanRetentionDays` (OTEL_SPAN_RETENTION_DAYS) or the edition's default, unless the caller overrides it. */
function retentionDays(override?: number): number {
  if (isValidRetentionDays(override)) return override;
  const configured = spanRetentionDays();
  return isValidRetentionDays(configured) ? configured : defaultSpanRetentionDays();
}

/** `otel.logRetentionDays` (OTEL_LOG_RETENTION_DAYS), else the span retention. */
function logRetentionDays(override?: number): number {
  if (isValidRetentionDays(override)) return override;
  const configuredLogRetention = getConfig().otel.logRetentionDays;
  if (isValidRetentionDays(configuredLogRetention)) {
    return configuredLogRetention;
  }
  return retentionDays();
}

function isValidRetentionDays(value: number | undefined): value is number {
  return (
    value !== undefined &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= MAX_SAFE_RETENTION_DAYS
  );
}
