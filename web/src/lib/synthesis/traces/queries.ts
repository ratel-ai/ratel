import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  not,
  notExists,
  notInArray,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import { type AnyPgColumn, alias, type SubqueryWithSelection, unionAll } from "drizzle-orm/pg-core";
import { getConfig } from "@/config";
import { CONFIG_DEFAULTS } from "@/config-defaults";
import { GEN_AI } from "@/lib/ingest/otlp/constants";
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
import { projectParam } from "@/lib/platform/db/project-param";
import { notOnHold } from "@/lib/platform/org-hold/sql";
import { otelTraceSummaries } from "@/lib/synthesis/traces/schema";
import {
  type AgentDimension,
  type AgentDimensionFilters,
  isAgentDimension,
} from "./agent-dimensions";
import * as fromClickHouse from "./clickhouse/queries";
import { containsText } from "./query-text";
import { lastModelCallFailedSql, rootFailedSql } from "./run-status-sql";
import {
  agentDimensionExpression,
  agentDimensionFilter,
  durationWithoutHumanWait,
  rolledUpToolName,
} from "./span-dimensions";
import { crossingTraces, isOneOf, summaryGaps } from "./summary-gaps";
import { commitTracesOf, type TraceFilter, traceFilterMatch } from "./trace-filters";
import { isUnpricedCall } from "./v2/cost-label";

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

type TraceFacetDimension = readonly [TraceFacetKey, SQL<string>];

interface TraceFacetCountRow {
  facet: TraceFacetKey;
  value: string | null;
  count: number;
}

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

/** Whether a read decides on the run or on its spans (RP-1797, RP-1798). */
export interface RunRuleOptions {
  /**
   * Decide on the run, as list_traces, get_run_stats and the Runs page do: a run failed when its
   * root span failed or its last model call failed (`runStatusOf`), each filter matches on the run
   * and a facet counts runs. Absent (the Overview, get_trace_health, the Spans tab): a run failed
   * when its root span reports an error status, and filters and facets read single spans.
   */
  byRun?: boolean;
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
  /** Runs with any failed span, recovered from or not. Only with `byRun`. */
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

/** The raw aggregate row both KPI reads produce, before shaping. */
interface TraceKpiRow {
  traceCount: number;
  errorTraceCount: number;
  averageLatencyMs: number | null;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: string;
}

type TraceDailyRow = Omit<TraceDailyAggregate, "totalTokens" | "costUsd"> & {
  costUsd: string;
};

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
/** The limits of `traceRollups`, which a test lowers. */
export interface TraceRollupLimits {
  /** More traces in the window than this: no read by trace id. */
  maxWindowTraceIds: number;
}
const TRACE_ROLLUP_LIMITS: TraceRollupLimits = { maxWindowTraceIds: 50_000 };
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
 * root, or the earliest in-window span of a trace with no root at all), so both
 * branches stay on the partial roots / started_at indexes instead of ranking
 * every span the project has ever retained. For a malformed trace straddling
 * the window boundary this surfaces the earliest in-window span rather than
 * hiding the trace because its overall-earliest span precedes the window.
 *
 * By start (the default sort), the page walks the roots index and stops at the
 * page (`startedRepresentatives`): it reads the page's rows, not the window's.
 * The other sorts rank every representative of the window. The page's numbers
 * come from one scan of its traces' spans and one group by. The walk and the
 * page read take the project as a parameter (`projectParam`), so a project that
 * the planner's statistics do not know is not planned as one row.
 */
export async function listTraces(
  projectId: string,
  options: ListTracesOptions = {},
  db: TraceQueriesDb = getDb(),
): Promise<TracePage> {
  const limit = pageSize(options.limit);
  const sort = options.sort ?? "started";
  // ADR-0025 stage 5: the same page from ClickHouse when the switch says so (`platform/clickhouse/read-store.ts`).
  const clickHouse = await telemetryReadClient();
  const { hasMore, pageRoots, aggregateByTrace } = clickHouse
    ? await clickHouseTracePage(
        clickHouse,
        projectId,
        { ...options, commitTraces: await commitTracesOf(projectId, options.traces, db) },
        limit,
      )
    : await postgresTracePage(projectId, options, limit, db);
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

/** One page of `listTraces` from ClickHouse: the roots, then the numbers of the page's traces. */
async function clickHouseTracePage(
  clickHouse: NonNullable<Awaited<ReturnType<typeof telemetryReadClient>>>,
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

/** One page of `listTraces` from Postgres: the representatives, then the numbers of the page's traces. */
async function postgresTracePage(
  projectId: string,
  options: ListTracesOptions,
  limit: number,
  db: TraceQueriesDb,
): Promise<TracePageRows> {
  const memberships = traceMembershipSubqueries(projectId, options, db);
  const sort = options.sort ?? "started";
  const direction = options.direction ?? "desc";
  const order = direction === "asc" ? asc : desc;
  const before = direction === "asc" ? gt : lt;
  const windowBounds = spanWindow(projectId, options);
  const representatives =
    sort === "started"
      ? startedRepresentatives(
          projectId,
          options,
          memberships,
          limit,
          await walkEnd(rootedWalk(projectId, options, memberships, limit, db), limit),
          db,
        )
      : windowRepresentatives(projectId, options, db);
  const rootColumns = {
    id: representatives.id,
    traceId: representatives.traceId,
    rootSpanId: representatives.rootSpanId,
    rootName: representatives.rootName,
    startedAt: representatives.startedAt,
    endedAt: representatives.endedAt,
    durationMs: representatives.durationMs,
    statusCode: representatives.statusCode,
    serviceName: representatives.serviceName,
    experimentName: representatives.experimentName,
    experimentArm: representatives.experimentArm,
  };
  const rootFilter = representativeFilter(projectId, options, memberships, {
    traceId: representatives.traceId,
    rootName: representatives.rootName,
  });
  const roots =
    sort === "tokens" || sort === "cost"
      ? await (() => {
          const traceTotals = db
            .select({
              traceId: otelSpans.traceId,
              totalTokens:
                sql<number>`coalesce(sum(coalesce(${otelSpans.inputTokens}, 0) + coalesce(${otelSpans.outputTokens}, 0)), 0)::float8`.as(
                  "total_tokens",
                ),
              costUsd: sql<number>`coalesce(sum(${otelSpans.costUsd}), 0)::float8`.as("cost_usd"),
            })
            .from(otelSpans)
            .where(and(eq(otelSpans.projectId, projectId), windowBounds))
            .groupBy(otelSpans.traceId)
            .as("trace_totals");
          const metricSort = sort === "tokens" ? traceTotals.totalTokens : traceTotals.costUsd;
          const metricSortExpression = sql<number>`${metricSort}`;
          const cursorFilter = options.cursor
            ? options.cursor.sortValue === undefined
              ? sql`false`
              : or(
                  before(metricSortExpression, options.cursor.sortValue),
                  and(
                    eq(metricSortExpression, options.cursor.sortValue),
                    before(representatives.traceId, options.cursor.traceId),
                  ),
                )
            : undefined;
          return db
            .select(rootColumns)
            .from(representatives)
            .innerJoin(traceTotals, eq(traceTotals.traceId, representatives.traceId))
            .where(and(rootFilter, cursorFilter))
            .orderBy(order(metricSortExpression), order(representatives.traceId))
            .limit(limit + 1);
        })()
      : await (() => {
          const recordSort =
            sort === "started" ? representatives.startedAt : representatives.durationMs;
          const cursorFilter =
            sort === "started"
              ? startedCursorFilter(options, representatives)
              : options.cursor
                ? options.cursor.sortValue === undefined
                  ? sql`false`
                  : or(
                      before(recordSort, options.cursor.sortValue),
                      and(
                        eq(recordSort, options.cursor.sortValue),
                        before(representatives.traceId, options.cursor.traceId),
                      ),
                    )
                : undefined;
          return db
            .select(rootColumns)
            .from(representatives)
            .where(and(rootFilter, cursorFilter))
            .orderBy(order(recordSort), order(representatives.traceId))
            .limit(limit + 1);
        })();
  const hasMore = roots.length > limit;
  const pageRoots = roots.slice(0, limit);
  if (pageRoots.length === 0) return { hasMore: false, pageRoots: [], aggregateByTrace: new Map() };
  const aggregateByTrace = await pageAggregates(
    projectId,
    options,
    pageRoots.map(({ traceId, id }) => ({ traceId, id })),
    db,
  );
  return { hasMore, pageRoots: pageRoots.map(({ id: _id, ...root }) => root), aggregateByTrace };
}

type TraceMemberships = ReturnType<typeof traceMembershipSubqueries>;

/** The columns of a trace's representative span, as `listTraces` pages them. */
function representativeColumns(spans: typeof otelSpans) {
  return {
    id: spans.id,
    traceId: spans.traceId,
    rootSpanId: spans.spanId,
    rootName: spans.name,
    startedAt: spans.startedAt,
    endedAt: spans.endedAt,
    durationMs: spans.durationMs,
    statusCode: spans.statusCode,
    serviceName: spans.serviceName,
    experimentName: spans.experimentName,
    experimentArm: spans.experimentArm,
  };
}

/**
 * The representatives that a page by start can hold, in two branches.
 *
 * Rooted: the walk of `rootedWalk`, again.
 *
 * Rootless: the earliest in-window span of a trace with no root at all. When the walk filled the
 * page, such a span comes before the walk's last row only if it started between that row
 * (`walkEnd`) and the cursor. So only the traces with a span in that slice are probed for a root.
 */
function startedRepresentatives(
  projectId: string,
  options: ListTracesOptions,
  memberships: TraceMemberships,
  limit: number,
  walkEnd: Date | null,
  db: TraceQueriesDb,
) {
  const project = projectParam(projectId);
  const ascending = options.direction === "asc";
  const slice = and(
    walkEnd ? (ascending ? lte : gte)(otelSpans.startedAt, walkEnd) : undefined,
    options.cursor
      ? (ascending ? gte : lte)(otelSpans.startedAt, options.cursor.startedAt)
      : undefined,
  );
  const sliceTraces = db
    .select({ traceId: otelSpans.traceId })
    .from(otelSpans)
    .where(and(eq(otelSpans.projectId, project), spanWindow(projectId, options), slice))
    .groupBy(otelSpans.traceId)
    .as("slice_traces");
  const rootProbe = alias(otelSpans, "root_probe");
  // A scalar sub-select, not NOT EXISTS: one index probe per trace of the slice (about a page of
  // them), never a join that reads every root of the project.
  const firstRoot = db
    .select({ spanId: rootProbe.spanId })
    .from(rootProbe)
    .where(
      and(
        eq(rootProbe.projectId, project),
        eq(rootProbe.traceId, sliceTraces.traceId),
        isNull(rootProbe.parentSpanId),
      ),
    )
    .limit(1);
  const rootlessCandidates = db
    .select({ traceId: sliceTraces.traceId })
    .from(sliceTraces)
    .where(sql`${firstRoot} is null`)
    .as("rootless_candidates");
  return unionAll(
    rootedWalk(projectId, options, memberships, limit, db),
    rootlessTraces(projectId, options, project, rootlessCandidates, db),
  ).as("trace_representatives");
}

/**
 * The rooted representatives of a page by start: a walk of the roots index in the page's order. A
 * root stays when no earlier root of its trace started in the window, and when it passes the
 * filters and the cursor. The LIMIT ends the walk at the page, so it reads the page's roots and
 * not the window's.
 */
function rootedWalk(
  projectId: string,
  options: ListTracesOptions,
  memberships: TraceMemberships,
  limit: number,
  db: TraceQueriesDb,
) {
  const project = projectParam(projectId);
  const order = options.direction === "asc" ? asc : desc;
  const earlierRoot = alias(otelSpans, "earlier_root");
  return db
    .select(representativeColumns(otelSpans))
    .from(otelSpans)
    .where(
      and(
        eq(otelSpans.projectId, project),
        isNull(otelSpans.parentSpanId),
        spanWindow(projectId, options),
        notExists(
          db
            .select({ present: sql`1` })
            .from(earlierRoot)
            .where(
              and(
                eq(earlierRoot.projectId, project),
                eq(earlierRoot.traceId, otelSpans.traceId),
                isNull(earlierRoot.parentSpanId),
                spanWindow(projectId, options, earlierRoot),
                sql`(${earlierRoot.startedAt}, ${earlierRoot.spanId}, ${earlierRoot.id}) < (${otelSpans.startedAt}, ${otelSpans.spanId}, ${otelSpans.id})`,
              ),
            ),
        ),
        representativeFilter(projectId, options, memberships, {
          traceId: otelSpans.traceId,
          rootName: otelSpans.name,
        }),
        startedCursorFilter(options, otelSpans),
      ),
    )
    .orderBy(order(otelSpans.startedAt), order(otelSpans.traceId))
    .limit(limit + 1);
}

/** The start of the walk's last row when the walk filled the page, else null. */
async function walkEnd(walk: Promise<{ startedAt: Date }[]>, limit: number): Promise<Date | null> {
  const rows = await walk;
  return rows.length > limit ? (rows.at(-1)?.startedAt ?? null) : null;
}

/**
 * Every representative of the window, for the sorts other than start: the earliest in-window root
 * of each trace, and the earliest in-window span of each trace with no root anywhere.
 *
 * Every step here is bounded by the window: an index-only walk of the covering
 * (project, started_at, trace_id) index minus in-window roots leaves a tiny candidate set, and
 * only those few candidates pay the "has a root anywhere?" probe, which also keeps a trace whose
 * root simply fell outside the window excluded (like the rooted branch). Cost stays O(in-window
 * spans), never O(retained spans).
 */
function windowRepresentatives(projectId: string, options: ListTracesOptions, db: TraceQueriesDb) {
  const windowBounds = spanWindow(projectId, options);
  const rootedTraces = db
    .selectDistinctOn([otelSpans.traceId], representativeColumns(otelSpans))
    .from(otelSpans)
    .where(and(eq(otelSpans.projectId, projectId), isNull(otelSpans.parentSpanId), windowBounds))
    .orderBy(asc(otelSpans.traceId), asc(otelSpans.startedAt), asc(otelSpans.spanId));
  const inWindowRootTraceIds = db
    .select({ traceId: otelSpans.traceId })
    .from(otelSpans)
    .where(and(eq(otelSpans.projectId, projectId), isNull(otelSpans.parentSpanId), windowBounds))
    .groupBy(otelSpans.traceId);
  const inWindowRootless = db
    .select({ traceId: otelSpans.traceId })
    .from(otelSpans)
    .where(and(eq(otelSpans.projectId, projectId), windowBounds))
    .groupBy(otelSpans.traceId)
    .having(notInArray(otelSpans.traceId, inWindowRootTraceIds))
    .as("in_window_rootless");
  const rootProbe = alias(otelSpans, "root_probe");
  const rootlessCandidates = db
    .select({ traceId: inWindowRootless.traceId })
    .from(inWindowRootless)
    .where(
      notExists(
        db
          .select({ present: sql`1` })
          .from(rootProbe)
          .where(
            and(
              eq(rootProbe.projectId, projectId),
              eq(rootProbe.traceId, inWindowRootless.traceId),
              isNull(rootProbe.parentSpanId),
            ),
          ),
      ),
    )
    .as("rootless_candidates");
  return unionAll(
    rootedTraces,
    rootlessTraces(projectId, options, projectId, rootlessCandidates, db),
  ).as("trace_representatives");
}

/** Each candidate trace with its earliest in-window span (a trace without a root). */
function rootlessTraces(
  projectId: string,
  options: ListTracesOptions,
  project: string | SQL,
  candidates: SubqueryWithSelection<{ traceId: typeof otelSpans.traceId }, string>,
  db: TraceQueriesDb,
) {
  const representative = db
    .select(representativeColumns(otelSpans))
    .from(otelSpans)
    .where(
      and(
        eq(otelSpans.projectId, project),
        spanWindow(projectId, options),
        eq(otelSpans.traceId, candidates.traceId),
      ),
    )
    .orderBy(asc(otelSpans.startedAt), asc(otelSpans.spanId))
    .limit(1)
    .as("rootless_representative");
  return db
    .select({
      id: representative.id,
      traceId: representative.traceId,
      rootSpanId: representative.rootSpanId,
      rootName: representative.rootName,
      startedAt: representative.startedAt,
      endedAt: representative.endedAt,
      durationMs: representative.durationMs,
      statusCode: representative.statusCode,
      serviceName: representative.serviceName,
      experimentName: representative.experimentName,
      experimentArm: representative.experimentArm,
    })
    .from(candidates)
    .crossJoinLateral(representative);
}

/** The filters of a representative: its root name, and the run filters on its trace id. */
function representativeFilter(
  projectId: string,
  options: ListTracesOptions,
  {
    dimensionTraceIds,
    conversationTraceIds,
    errorTraceIds,
    experimentTraceIds,
    facetTraceIds,
    runTraceIds,
  }: TraceMemberships,
  representative: { traceId: AnyPgColumn; rootName: AnyPgColumn },
) {
  return and(
    options.rootName !== undefined
      ? containsText(representative.rootName, options.rootName)
      : undefined,
    errorTraceIds ? inArray(representative.traceId, errorTraceIds) : undefined,
    experimentTraceIds ? inArray(representative.traceId, experimentTraceIds) : undefined,
    dimensionTraceIds ? inArray(representative.traceId, dimensionTraceIds) : undefined,
    conversationTraceIds ? inArray(representative.traceId, conversationTraceIds) : undefined,
    facetTraceIds ? inArray(representative.traceId, facetTraceIds) : undefined,
    ...runTraceIds.map((ids) => inArray(representative.traceId, ids)),
    traceFilterMatch(projectId, options.traces, sql`${representative.traceId}`) ?? undefined,
  );
}

/** Past the cursor of a page by start: a later start, or the same start and a later trace id. */
function startedCursorFilter(
  { cursor, direction }: ListTracesOptions,
  representative: { startedAt: AnyPgColumn; traceId: AnyPgColumn },
) {
  if (!cursor) return undefined;
  const before = direction === "asc" ? gt : lt;
  return or(
    before(representative.startedAt, cursor.startedAt),
    and(
      eq(representative.startedAt, cursor.startedAt),
      before(representative.traceId, cursor.traceId),
    ),
  );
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

/**
 * The numbers of a page's traces: one scan of their spans and one group by, with no join that the
 * planner could loop over.
 *
 * Deliberate mixed scoping: `spanCount`/`errorCount` describe the *structure* of the whole trace
 * (a trace is one unit however its spans straddle the window), while the token/cost totals are
 * window-bound so the tokens/cost sort ranks pages by in-window activity rather than lifetime
 * totals. The experiment pair is the first span with one: a span that matches the experiment
 * filters first, then the root, then by start. `rootFailed` is the representative's (`id`).
 */
async function pageAggregates(
  projectId: string,
  options: ListTracesOptions,
  representatives: readonly { traceId: string; id: string }[],
  db: TraceQueriesDb,
): Promise<Map<string, PageAggregate>> {
  const windowBounds = spanWindow(projectId, options);
  const activeExperimentPairFilter = and(
    options.experiment !== undefined
      ? containsText(otelSpans.experimentName, options.experiment)
      : undefined,
    options.arm !== undefined ? containsText(otelSpans.experimentArm, options.arm) : undefined,
  );
  const pairPriority =
    activeExperimentPairFilter === undefined
      ? sql<number>`0`
      : sql<number>`case when ${activeExperimentPairFilter} then 0 else 1 end`;
  const pairOrder = sql`${pairPriority}, case when ${otelSpans.parentSpanId} is null then 0 else 1 end, ${otelSpans.startedAt}, ${otelSpans.spanId}, ${otelSpans.id}`;
  const hasPair = or(isNotNull(otelSpans.experimentName), isNotNull(otelSpans.experimentArm));
  const rows = await db
    .select({
      traceId: otelSpans.traceId,
      spanCount: sql<number>`count(*)::int`,
      errorCount: sql<number>`count(*) filter (where ${otelSpans.statusCode} = 2)::int`,
      inputTokens: windowBounds
        ? sql<number>`coalesce(sum(${otelSpans.inputTokens}) filter (where ${windowBounds}), 0)::float8`
        : sql<number>`coalesce(sum(${otelSpans.inputTokens}), 0)::float8`,
      outputTokens: windowBounds
        ? sql<number>`coalesce(sum(${otelSpans.outputTokens}) filter (where ${windowBounds}), 0)::float8`
        : sql<number>`coalesce(sum(${otelSpans.outputTokens}), 0)::float8`,
      costUsd: windowBounds
        ? sql<string>`coalesce(sum(${otelSpans.costUsd}) filter (where ${windowBounds}), 0)::text`
        : sql<string>`coalesce(sum(${otelSpans.costUsd}), 0)::text`,
      unpricedCalls: sql<number>`count(*) filter (where ${and(unpricedCall(), windowBounds)})::int`,
      lastModelCallFailed: lastModelCallFailedSql(otelSpans),
      experimentName: sql<
        string | null
      >`(array_agg(${otelSpans.experimentName} order by ${pairOrder}) filter (where ${hasPair}))[1]`,
      experimentArm: sql<
        string | null
      >`(array_agg(${otelSpans.experimentArm} order by ${pairOrder}) filter (where ${hasPair}))[1]`,
      rootFailed: sql<boolean>`coalesce(bool_or(${rootFailedSql(otelSpans.statusCode, otelSpans.attributes)}) filter (where ${inArray(
        otelSpans.id,
        representatives.map(({ id }) => id),
      )}), false)`,
    })
    .from(otelSpans)
    .where(
      and(
        eq(otelSpans.projectId, projectParam(projectId)),
        inArray(
          otelSpans.traceId,
          representatives.map(({ traceId }) => traceId),
        ),
      ),
    )
    .groupBy(otelSpans.traceId);
  return new Map(rows.map((row) => [row.traceId, row]));
}

/** List individual project spans in a stable newest-first cursor frame. */
export async function listSpans(
  projectId: string,
  options: ListSpansOptions = {},
  db: TraceQueriesDb = getDb(),
): Promise<SpanPage> {
  const limit = spanPageSize(options.limit);
  const clickHouse = await telemetryReadClient();
  if (clickHouse) {
    const rows = await fromClickHouse.listSpanRows(clickHouse, projectId, options, limit);
    return spanPage(rows.slice(0, limit), rows.length > limit, options.sort ?? "started");
  }
  const toolName = sql<string | null>`${otelSpans.attributes} ->> 'gen_ai.tool.name'`;
  const sort = options.sort ?? "started";
  const direction = options.direction ?? "desc";
  const order = direction === "asc" ? asc : desc;
  const before = direction === "asc" ? gt : lt;
  const totalTokens = sql<number>`coalesce(${otelSpans.inputTokens}, 0) + coalesce(${otelSpans.outputTokens}, 0)`;
  const costUsd = sql<number>`coalesce(${otelSpans.costUsd}, 0)::float8`;
  const metricSort =
    sort === "duration" ? otelSpans.durationMs : sort === "tokens" ? totalTokens : costUsd;
  const metricSortExpression = sql<number>`${metricSort}`;
  const cursorFilter = options.cursor
    ? sort === "started"
      ? or(
          before(otelSpans.startedAt, options.cursor.startedAt),
          and(
            eq(otelSpans.startedAt, options.cursor.startedAt),
            before(otelSpans.id, options.cursor.id),
          ),
        )
      : options.cursor.sortValue === undefined
        ? sql`false`
        : or(
            before(metricSortExpression, options.cursor.sortValue),
            and(
              eq(metricSortExpression, options.cursor.sortValue),
              before(otelSpans.id, options.cursor.id),
            ),
          )
    : undefined;
  const rows = await db
    .select({
      id: otelSpans.id,
      traceId: otelSpans.traceId,
      spanId: otelSpans.spanId,
      parentSpanId: otelSpans.parentSpanId,
      name: otelSpans.name,
      kind: otelSpans.kind,
      spanClass: otelSpans.spanClass,
      startedAt: otelSpans.startedAt,
      durationMs: otelSpans.durationMs,
      statusCode: otelSpans.statusCode,
      serviceName: otelSpans.serviceName,
      operationName: otelSpans.operationName,
      model: otelSpans.model,
      toolName,
      inputTokens: otelSpans.inputTokens,
      outputTokens: otelSpans.outputTokens,
      costUsd: otelSpans.costUsd,
      experimentName: otelSpans.experimentName,
    })
    .from(otelSpans)
    .where(and(eq(otelSpans.projectId, projectId), spanFacetFilter(options), cursorFilter))
    .orderBy(
      order(sort === "started" ? otelSpans.startedAt : metricSortExpression),
      order(otelSpans.id),
    )
    .limit(limit + 1);
  const items = rows.slice(0, limit).map((row): SpanSummary => {
    const inputTokens = row.inputTokens ?? 0;
    const outputTokens = row.outputTokens ?? 0;
    return {
      ...row,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      costUsd: Number(row.costUsd ?? 0),
      unpriced: isUnpricedCall(row),
    };
  });
  return spanPage(items, rows.length > limit, sort);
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

/**
 * Count span facets after applying the active filter frame. Each dimension
 * ignores its own checkbox selections so alternatives remain discoverable.
 */
export async function getTraceFacets(
  projectId: string,
  options: TraceFacetOptions = {},
  db: TraceQueriesDb = getDb(),
): Promise<TraceFacets> {
  const environment = sql<string>`coalesce(${otelSpans.attributes} ->> 'deployment.environment.name', ${otelSpans.attributes} ->> 'deployment.environment')`;
  const tool = sql<string>`${otelSpans.attributes} ->> 'gen_ai.tool.name'`;
  const dimensions = [
    ["service", sql<string>`${otelSpans.serviceName}`],
    ["name", sql<string>`${otelSpans.name}`],
    ["status", sql<string>`${otelSpans.statusCode}::text`],
    ["kind", sql<string>`${otelSpans.kind}::text`],
    ["environment", environment],
    ["model", sql<string>`${otelSpans.model}`],
    ["tool", tool],
    ["experiment", sql<string>`${otelSpans.experimentName}`],
    ["arm", sql<string>`${otelSpans.experimentArm}`],
  ] as const satisfies readonly TraceFacetDimension[];
  const selectedDimensions = dimensions.filter(([facet]) => hasActiveFacetFilter(options, facet));
  const sharedDimensions = dimensions.filter(([facet]) => !hasActiveFacetFilter(options, facet));
  const clickHouse = await telemetryReadClient();
  const rows = (
    await Promise.all(
      clickHouse
        ? [
            ...(sharedDimensions.length > 0
              ? [
                  fromClickHouse.countFacetValues(
                    clickHouse,
                    projectId,
                    options,
                    sharedDimensions.map(([facet]) => facet),
                    TRACE_FACET_VALUE_LIMIT,
                  ),
                ]
              : []),
            ...selectedDimensions.map(([facet]) =>
              fromClickHouse.countFacetValues(
                clickHouse,
                projectId,
                options,
                [facet],
                TRACE_FACET_VALUE_LIMIT,
                facet,
              ),
            ),
          ]
        : [
            ...(sharedDimensions.length > 0
              ? [countFacetValues(projectId, options, sharedDimensions, db)]
              : []),
            ...selectedDimensions.map((dimension) =>
              countFacetValues(projectId, options, [dimension], db, dimension[0]),
            ),
          ],
    )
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
  db: TraceQueriesDb = getDb(),
): Promise<TraceAggregateSummary> {
  const clickHouse = await telemetryReadClient();
  if (clickHouse) return fromClickHouse.getSpanAggregates(clickHouse, projectId, options);
  const count = sql<number>`count(*)::int`;
  const errorCount = sql<number>`count(*) filter (where ${otelSpans.statusCode} = 2)::int`;
  const totalTokens = sql<number>`coalesce(sum(coalesce(${otelSpans.inputTokens}, 0) + coalesce(${otelSpans.outputTokens}, 0)), 0)::float8`;
  const where = and(eq(otelSpans.projectId, projectId), spanFacetFilter(options));
  const day = sql<string>`to_char(date_trunc('day', ${otelSpans.startedAt} at time zone 'UTC'), 'YYYY-MM-DD')`;
  const hour = sql<number>`extract(hour from ${otelSpans.startedAt} at time zone 'UTC')::int`;
  const [totals, volume] = await Promise.all([
    db
      .select({
        count,
        errorCount,
        p50DurationMs: sql<
          number | null
        >`percentile_cont(0.5) within group (order by ${otelSpans.durationMs})::float8`,
        p95DurationMs: sql<
          number | null
        >`percentile_cont(0.95) within group (order by ${otelSpans.durationMs})::float8`,
        p99DurationMs: sql<
          number | null
        >`percentile_cont(0.99) within group (order by ${otelSpans.durationMs})::float8`,
        costUsd: sql<number>`coalesce(sum(${otelSpans.costUsd}), 0)::float8`,
        totalTokens,
      })
      .from(otelSpans)
      .where(where),
    options.volumeBucket === "hour"
      ? db
          .select({ day, hour, count, errorCount })
          .from(otelSpans)
          .where(where)
          .groupBy(day, hour)
          .orderBy(day, hour)
      : db
          .select({ day, count, errorCount })
          .from(otelSpans)
          .where(where)
          .groupBy(day)
          .orderBy(day),
  ]);
  const row = totals[0];
  const aggregateCount = row?.count ?? 0;
  const aggregateErrors = row?.errorCount ?? 0;

  return {
    count: aggregateCount,
    errorCount: aggregateErrors,
    errorRate: aggregateCount === 0 ? 0 : aggregateErrors / aggregateCount,
    p50DurationMs: row?.p50DurationMs ?? null,
    p95DurationMs: row?.p95DurationMs ?? null,
    p99DurationMs: row?.p99DurationMs ?? null,
    costUsd: row?.costUsd ?? 0,
    totalTokens: row?.totalTokens ?? 0,
    volume,
  };
}

/**
 * Trace-grain totals filtered by root fields and matching child spans. Volume
 * is per UTC day, or per UTC hour of each day with `volumeBucket: "hour"`.
 *
 * A trace comes from its `otel_trace_summaries` row when that row gives the same figures as its
 * spans, else from its spans (`summaryGaps`), so the read does not grow with the spans.
 */
export async function getTraceAggregates(
  projectId: string,
  options: ListTracesOptions & TraceWindow & TraceVolumeOptions & RunRuleOptions,
  db: TraceQueriesDb = getDb(),
): Promise<TraceAggregateSummary> {
  const clickHouse = await telemetryReadClient();
  if (clickHouse) {
    return fromClickHouse.getTraceAggregates(clickHouse, projectId, {
      ...options,
      commitTraces: await commitTracesOf(projectId, options.traces, db),
    });
  }
  const gaps = summariesAnswer(options) ? await summaryGaps(projectId, options, db) : null;
  const rollups = gaps
    ? summaryTraceRollups(projectId, options, gaps, db)
    : await traceRollups(projectId, options, db);
  const {
    dimensionTraceIds,
    conversationTraceIds,
    errorTraceIds,
    experimentTraceIds,
    facetTraceIds,
    runTraceIds,
  } = traceMembershipSubqueries(projectId, options, db);
  const where = and(
    options.rootName ? containsText(rollups.rootName, options.rootName) : undefined,
    dimensionTraceIds ? inArray(rollups.traceId, dimensionTraceIds) : undefined,
    conversationTraceIds ? inArray(rollups.traceId, conversationTraceIds) : undefined,
    errorTraceIds ? inArray(rollups.traceId, errorTraceIds) : undefined,
    experimentTraceIds ? inArray(rollups.traceId, experimentTraceIds) : undefined,
    facetTraceIds ? inArray(rollups.traceId, facetTraceIds) : undefined,
    ...runTraceIds.map((ids) => inArray(rollups.traceId, ids)),
    traceFilterMatch(projectId, options.traces, sql`${rollups.traceId}`) ?? undefined,
  );
  const count = sql<number>`count(*)::int`;
  const errorCount = sql<number>`coalesce(sum(${rollups.hasError}), 0)::int`;
  const day = sql<string>`to_char(date_trunc('day', ${rollups.startedAt} at time zone 'UTC'), 'YYYY-MM-DD')`;
  const hour = sql<number>`extract(hour from ${rollups.startedAt} at time zone 'UTC')::int`;
  const [totals, volume] = await Promise.all([
    db
      .select({
        count,
        errorCount,
        p50DurationMs: sql<
          number | null
        >`percentile_cont(0.5) within group (order by ${rollups.durationMs})::float8`,
        p95DurationMs: sql<
          number | null
        >`percentile_cont(0.95) within group (order by ${rollups.durationMs})::float8`,
        p99DurationMs: sql<
          number | null
        >`percentile_cont(0.99) within group (order by ${rollups.durationMs})::float8`,
        costUsd: sql<number>`coalesce(sum(${rollups.costUsd}), 0)::float8`,
        totalTokens: sql<number>`coalesce(sum(${rollups.inputTokens} + ${rollups.outputTokens}), 0)::float8`,
        failedSpanCount: sql<number>`coalesce(sum(${rollups.hasFailedSpan}), 0)::int`,
      })
      .from(rollups)
      .where(where),
    options.volumeBucket === "hour"
      ? db
          .select({ day, hour, count, errorCount })
          .from(rollups)
          .where(where)
          .groupBy(day, hour)
          .orderBy(day, hour)
      : db.select({ day, count, errorCount }).from(rollups).where(where).groupBy(day).orderBy(day),
  ]);
  const row = totals[0];
  const aggregateCount = row?.count ?? 0;
  const aggregateErrors = row?.errorCount ?? 0;

  return {
    count: aggregateCount,
    errorCount: aggregateErrors,
    errorRate: aggregateCount === 0 ? 0 : aggregateErrors / aggregateCount,
    p50DurationMs: row?.p50DurationMs ?? null,
    p95DurationMs: row?.p95DurationMs ?? null,
    p99DurationMs: row?.p99DurationMs ?? null,
    costUsd: row?.costUsd ?? 0,
    totalTokens: row?.totalTokens ?? 0,
    volume,
    ...(options.byRun ? { failedSpanCount: row?.failedSpanCount ?? 0 } : {}),
  };
}

/** Aggregate spans by operation, model, or tool with database percentiles. */
export async function listOperations(
  projectId: string,
  options: ListOperationsOptions = {},
  db: TraceQueriesDb = getDb(),
): Promise<OperationAggregate[]> {
  const clickHouse = await telemetryReadClient();
  if (clickHouse) {
    return fromClickHouse.listOperations(clickHouse, projectId, options, OPERATION_AGGREGATE_LIMIT);
  }
  const groupBy = options.groupBy ?? "name";
  const groupKey = isAgentDimension(groupBy)
    ? agentDimensionExpression(groupBy)
    : groupBy === "model"
      ? otelSpans.model
      : groupBy === "tool"
        ? // A per-command tool reads its base name: `Bash:git` is `Bash` (AOBS-5).
          rolledUpToolName()
        : otelSpans.name;
  const count = sql<number>`count(*)::int`;
  const errorCount = sql<number>`count(*) filter (where ${otelSpans.statusCode} = 2)::int`;
  const errorRate = sql<number>`(count(*) filter (where ${otelSpans.statusCode} = 2))::float8 / count(*)`;
  // The latency of a group leaves out the time a step waited for a person (AOBS-7).
  const duration = durationWithoutHumanWait();
  const p50 = sql<number>`percentile_cont(0.5) within group (order by ${duration})::float8`;
  const p95 = sql<number>`percentile_cont(0.95) within group (order by ${duration})::float8`;
  const p99 = sql<number>`percentile_cont(0.99) within group (order by ${duration})::float8`;
  const cost = sql<number>`coalesce(sum(${otelSpans.costUsd}), 0)::float8`;
  const tokens = sql<number>`coalesce(sum(coalesce(${otelSpans.inputTokens}, 0) + coalesce(${otelSpans.outputTokens}, 0)), 0)::float8`;
  const sort = operationSortExpression(options.sort ?? "count", groupKey, {
    count,
    errorRate,
    p50,
    p95,
    p99,
    cost,
    tokens,
  });
  const order = options.direction === "asc" ? asc : desc;
  const rows = await db
    .select({
      key: groupKey,
      count,
      errorCount,
      errorRate,
      p50DurationMs: p50,
      p95DurationMs: p95,
      p99DurationMs: p99,
      costUsd: cost,
      totalTokens: tokens,
    })
    .from(otelSpans)
    .where(
      and(
        eq(otelSpans.projectId, projectId),
        spanFacetFilter(options),
        groupBy === "name" ? undefined : isNotNull(groupKey),
        groupBy === "name" ? undefined : sql`btrim(${groupKey}) <> ''`,
      ),
    )
    .groupBy(groupKey)
    .orderBy(order(sort), asc(groupKey))
    .limit(OPERATION_AGGREGATE_LIMIT);

  return rows.flatMap((row): OperationAggregate[] =>
    row.key === null
      ? []
      : [
          {
            ...row,
            key: row.key,
          },
        ],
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
  db: TraceQueriesDb = getDb(),
): Promise<Map<string, number>> {
  const clickHouse = await telemetryReadClient();
  if (clickHouse) return fromClickHouse.countToolCalls(clickHouse, projectId, since, until);
  const tool = rolledUpToolName();
  const rows = await db
    .select({ tool, calls: sql<number>`count(*)::int` })
    .from(otelSpans)
    .where(
      and(
        eq(otelSpans.projectId, projectId),
        gte(otelSpans.startedAt, since),
        until ? lt(otelSpans.startedAt, until) : undefined,
        isNotNull(tool),
        sql`btrim(${tool}) <> ''`,
      ),
    )
    .groupBy(tool);
  return new Map(rows.flatMap((row) => (row.tool === null ? [] : [[row.tool, row.calls]])));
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
  db: TraceQueriesDb = getDb(),
): Promise<OtelSpan[]> {
  return (await getTraceSpansWithTruncation(projectId, traceId, db)).spans;
}

export async function getTraceSpansWithTruncation(
  projectId: string,
  traceId: string,
  db: TraceQueriesDb = getDb(),
): Promise<TraceSpanLoad> {
  const clickHouse = await telemetryReadClient();
  // A trace ClickHouse has no span of (a write the reconcile has not repaired yet) reads Postgres.
  const fromCh = clickHouse
    ? await fromClickHouse.getTraceSpans(clickHouse, projectId, traceId, TRACE_SPAN_LIMIT + 1)
    : [];
  const rows =
    fromCh.length > 0
      ? fromCh
      : await db
          .select()
          .from(otelSpans)
          .where(and(eq(otelSpans.projectId, projectId), eq(otelSpans.traceId, traceId)))
          .orderBy(asc(otelSpans.startedAt), asc(otelSpans.spanId))
          .limit(TRACE_SPAN_LIMIT + 1);

  return {
    spans: rows.slice(0, TRACE_SPAN_LIMIT),
    truncated: rows.length > TRACE_SPAN_LIMIT,
  };
}

/** List arm-anchored experiment events for one project-scoped trace. */
export async function listTraceLifecycleEvents(
  projectId: string,
  traceId: string,
  db: TraceQueriesDb = getDb(),
): Promise<TraceLifecycleEvent[]> {
  const clickHouse = await telemetryReadClient();
  if (clickHouse) {
    const events = await fromClickHouse.listTraceLifecycleEvents(
      clickHouse,
      projectId,
      traceId,
      TRACE_LIFECYCLE_EVENT_NAMES,
    );
    // None in ClickHouse can be a write it missed: Postgres is still the record.
    if (events.length > 0) return events;
  }
  return db
    .select({
      id: otelLogs.id,
      eventName: otelLogs.eventName,
      occurredAt: otelLogs.occurredAt,
      spanId: otelLogs.spanId,
      experimentName: otelLogs.experimentName,
      experimentArm: otelLogs.experimentArm,
      experimentRole: otelLogs.experimentRole,
      experimentSelectionId: otelLogs.experimentSelectionId,
      experimentAttrs: otelLogs.experimentAttrs,
    })
    .from(otelLogs)
    .where(
      and(
        eq(otelLogs.projectId, projectId),
        eq(otelLogs.traceId, traceId),
        inArray(otelLogs.eventName, [...TRACE_LIFECYCLE_EVENT_NAMES]),
      ),
    )
    .orderBy(asc(otelLogs.occurredAt), asc(otelLogs.id));
}

/** Aggregate trace-level KPIs without weighting traces by their span counts. */
export async function getTraceKpis(
  projectId: string,
  window: TraceWindow & RunRuleOptions,
  db: TraceQueriesDb = getDb(),
  limits: TraceRollupLimits = TRACE_ROLLUP_LIMITS,
): Promise<TraceKpis> {
  const clickHouse = await telemetryReadClient();
  if (clickHouse) return fromClickHouse.getTraceKpis(clickHouse, projectId, window);
  const rollups = await traceRollups(projectId, window, db, limits);
  const [row] = await db
    .select({
      traceCount: sql<number>`count(*)::int`,
      errorTraceCount: sql<number>`coalesce(sum(${rollups.hasError}), 0)::int`,
      averageLatencyMs: sql<number | null>`avg(${rollups.durationMs})::float8`,
      p50LatencyMs: sql<
        number | null
      >`percentile_cont(0.5) within group (order by ${rollups.durationMs})::float8`,
      p95LatencyMs: sql<
        number | null
      >`percentile_cont(0.95) within group (order by ${rollups.durationMs})::float8`,
      inputTokens: sql<number>`coalesce(sum(${rollups.inputTokens}), 0)::float8`,
      outputTokens: sql<number>`coalesce(sum(${rollups.outputTokens}), 0)::float8`,
      costUsd: sql<string>`coalesce(sum(${rollups.costUsd}), 0)::text`,
    })
    .from(rollups);

  return toTraceKpis(row);
}

/** Sparse UTC-day aggregates for volume and KPI trend charts. */
export async function getTraceDailyAggregates(
  projectId: string,
  window: TraceWindow,
  db: TraceQueriesDb = getDb(),
  limits: TraceRollupLimits = TRACE_ROLLUP_LIMITS,
): Promise<TraceDailyAggregate[]> {
  const clickHouse = await telemetryReadClient();
  if (clickHouse) return fromClickHouse.getTraceDailyAggregates(clickHouse, projectId, window);
  const rollups = await traceRollups(projectId, window, db, limits);
  const day = sql<string>`to_char(date_trunc('day', ${rollups.startedAt} at time zone 'UTC'), 'YYYY-MM-DD')`;
  const rows = await db
    .select({
      day,
      traceCount: sql<number>`count(*)::int`,
      errorTraceCount: sql<number>`coalesce(sum(${rollups.hasError}), 0)::int`,
      averageLatencyMs: sql<number>`coalesce(avg(${rollups.durationMs}), 0)::float8`,
      inputTokens: sql<number>`coalesce(sum(${rollups.inputTokens}), 0)::float8`,
      outputTokens: sql<number>`coalesce(sum(${rollups.outputTokens}), 0)::float8`,
      costUsd: sql<string>`coalesce(sum(${rollups.costUsd}), 0)::text`,
    })
    .from(rollups)
    .groupBy(day)
    .orderBy(day);

  return rows.map(toTraceDailyAggregate);
}

/**
 * `getTraceKpis` read off the `otel_trace_summaries` silver table instead of the
 * live span join — identical shape, cost bounded by trace count rather than span
 * count, which is what keeps the KPI band renderable on the densest projects.
 *
 * Percentiles stay exact (both paths aggregate exactly one duration per trace).
 * The one behavioral difference is the boundary rule: a summary pins the
 * whole-trace canonical representative, so a window-straddling trace lands in
 * the window that representative belongs to rather than being re-picked per
 * window. Pinned by an integration test.
 */
export async function getTraceKpisFromSummaries(
  projectId: string,
  window: TraceWindow,
  db: TraceQueriesDb = getDb(),
): Promise<TraceKpis> {
  const clickHouse = await telemetryReadClient();
  if (clickHouse) return fromClickHouse.getTraceKpisFromSummaries(clickHouse, projectId, window);
  const [row] = await db
    .select({
      traceCount: sql<number>`count(*)::int`,
      errorTraceCount: sql<number>`count(*) filter (where ${summaryIsError()})::int`,
      averageLatencyMs: sql<number | null>`avg(${otelTraceSummaries.durationMs})::float8`,
      p50LatencyMs: sql<
        number | null
      >`percentile_cont(0.5) within group (order by ${otelTraceSummaries.durationMs})::float8`,
      p95LatencyMs: sql<
        number | null
      >`percentile_cont(0.95) within group (order by ${otelTraceSummaries.durationMs})::float8`,
      inputTokens: sql<number>`coalesce(sum(${otelTraceSummaries.inputTokens}), 0)::float8`,
      outputTokens: sql<number>`coalesce(sum(${otelTraceSummaries.outputTokens}), 0)::float8`,
      costUsd: sql<string>`coalesce(sum(${otelTraceSummaries.costUsd}), 0)::text`,
    })
    .from(otelTraceSummaries)
    .where(summaryWindow(projectId, window));

  return toTraceKpis(row);
}

/** `getTraceDailyAggregates` off the summary table. See `getTraceKpisFromSummaries`. */
export async function getTraceDailyAggregatesFromSummaries(
  projectId: string,
  window: TraceWindow,
  db: TraceQueriesDb = getDb(),
): Promise<TraceDailyAggregate[]> {
  const clickHouse = await telemetryReadClient();
  if (clickHouse) {
    return fromClickHouse.getTraceDailyAggregatesFromSummaries(clickHouse, projectId, window);
  }
  const day = sql<string>`to_char(date_trunc('day', ${otelTraceSummaries.startedAt} at time zone 'UTC'), 'YYYY-MM-DD')`;
  const rows = await db
    .select({
      day,
      traceCount: sql<number>`count(*)::int`,
      errorTraceCount: sql<number>`count(*) filter (where ${summaryIsError()})::int`,
      averageLatencyMs: sql<number>`coalesce(avg(${otelTraceSummaries.durationMs}), 0)::float8`,
      inputTokens: sql<number>`coalesce(sum(${otelTraceSummaries.inputTokens}), 0)::float8`,
      outputTokens: sql<number>`coalesce(sum(${otelTraceSummaries.outputTokens}), 0)::float8`,
      costUsd: sql<string>`coalesce(sum(${otelTraceSummaries.costUsd}), 0)::text`,
    })
    .from(otelTraceSummaries)
    .where(summaryWindow(projectId, window))
    .groupBy(day)
    .orderBy(day);

  return rows.map(toTraceDailyAggregate);
}

/** Explain an empty traces view without evaluating the ingest feature flag. */
export async function getTracesIngestDiagnostics(
  projectId: string,
  db: TraceQueriesDb = getDb(),
): Promise<TracesIngestDiagnostics> {
  const clickHouse = await telemetryReadClient();
  const [eventRows, spanRows] = await Promise.all([
    db
      .select({
        latest: sql<
          string | Date | null
        >`max(coalesce(${events.occurredAt}, ${events.receivedAt}))`,
      })
      .from(events)
      .where(eq(events.projectId, projectId)),
    clickHouse
      ? fromClickHouse.latestSpanAt(clickHouse, projectId).then((latest) => [{ latest }])
      : db
          .select({
            latest: sql<string | Date | null>`max(${otelSpans.startedAt})`,
          })
          .from(otelSpans)
          .where(eq(otelSpans.projectId, projectId)),
  ]);
  const latestEventAt = dateOrNull(eventRows[0]?.latest);
  const latestSpanAt = dateOrNull(spanRows[0]?.latest);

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

/** The trace ids that each run filter of `listTraces` keeps, one subquery per filter. */
export function traceMembershipSubqueries(
  projectId: string,
  options: ListTracesOptions,
  db: TraceQueriesDb,
) {
  const spanToolName = sql<string | null>`${otelSpans.attributes} ->> 'gen_ai.tool.name'`;
  const dimensionTraceIds =
    options.spanName !== undefined || options.model !== undefined || options.tool !== undefined
      ? db
          .select({ traceId: otelSpans.traceId })
          .from(otelSpans)
          .where(
            and(
              eq(otelSpans.projectId, projectId),
              options.since ? gte(otelSpans.startedAt, options.since) : undefined,
              options.until ? lt(otelSpans.startedAt, options.until) : undefined,
              options.spanName !== undefined
                ? containsText(otelSpans.name, options.spanName)
                : undefined,
              options.model !== undefined
                ? containsText(otelSpans.model, options.model)
                : undefined,
              options.tool !== undefined ? containsText(spanToolName, options.tool) : undefined,
            ),
          )
          .groupBy(otelSpans.traceId)
      : undefined;
  // Its own membership, not a `dimensionTraceIds` condition: the id sits on
  // the root and the model calls, the other dimensions often on a tool span.
  const conversationTraceIds = options.conversation
    ? db
        .select({ traceId: otelSpans.traceId })
        .from(otelSpans)
        .where(
          and(
            eq(otelSpans.projectId, projectId),
            options.since ? gte(otelSpans.startedAt, options.since) : undefined,
            options.until ? lt(otelSpans.startedAt, options.until) : undefined,
            // Or the id that a key of the project's own mapping gave (ADR-0026).
            sql`(${otelSpans.attributes} ->> ${GEN_AI.conversationId} = ${options.conversation}
              or (${otelSpans.sessionKeyRank} is not null and ${otelSpans.sessionId} = ${options.conversation}))`,
          ),
        )
        .groupBy(otelSpans.traceId)
    : undefined;
  if (options.byRun) {
    return {
      dimensionTraceIds: undefined,
      conversationTraceIds,
      errorTraceIds: undefined,
      experimentTraceIds: undefined,
      facetTraceIds: undefined,
      runTraceIds: runMemberships(projectId, options, db),
    };
  }
  const errorTraceIds = options.errorOnly
    ? db
        .select({ traceId: otelSpans.traceId })
        .from(otelSpans)
        .where(
          and(
            eq(otelSpans.projectId, projectId),
            options.since ? gte(otelSpans.startedAt, options.since) : undefined,
            options.until ? lt(otelSpans.startedAt, options.until) : undefined,
            eq(otelSpans.statusCode, 2),
          ),
        )
        .groupBy(otelSpans.traceId)
    : undefined;
  const experimentTraceIds =
    options.experiment !== undefined || options.arm !== undefined
      ? db
          .select({ traceId: otelSpans.traceId })
          .from(otelSpans)
          .where(
            and(
              eq(otelSpans.projectId, projectId),
              options.since ? gte(otelSpans.startedAt, options.since) : undefined,
              options.until ? lt(otelSpans.startedAt, options.until) : undefined,
              options.experiment !== undefined
                ? containsText(otelSpans.experimentName, options.experiment)
                : undefined,
              options.arm !== undefined
                ? containsText(otelSpans.experimentArm, options.arm)
                : undefined,
            ),
          )
          .groupBy(otelSpans.traceId)
      : undefined;
  const facetTraceIds = hasTraceFacetFilters(options)
    ? db
        .select({ traceId: otelSpans.traceId })
        .from(otelSpans)
        .where(
          and(
            eq(otelSpans.projectId, projectId),
            spanFacetFilter({
              since: options.since,
              until: options.until,
              name: options.spanName,
              model: options.model,
              tool: options.tool,
              experiment: options.experiment,
              arm: options.arm,
              errorOnly: options.errorOnly,
              services: options.services,
              names: options.names,
              statuses: options.statuses,
              kinds: options.kinds,
              environments: options.environments,
              models: options.models,
              experiments: options.experiments,
              arms: options.arms,
              minDurationMs: options.minDurationMs,
              maxDurationMs: options.maxDurationMs,
              minTokens: options.minTokens,
              maxTokens: options.maxTokens,
              minCostUsd: options.minCostUsd,
              maxCostUsd: options.maxCostUsd,
            }),
          ),
        )
        .groupBy(otelSpans.traceId)
    : undefined;

  return {
    dimensionTraceIds,
    conversationTraceIds,
    errorTraceIds,
    experimentTraceIds,
    facetTraceIds,
    runTraceIds: [],
  };
}

/** What a run must match, each condition on its own (`runMemberships`). */
interface RunMembershipFilters extends TraceFacetFilters {
  since?: Date;
  until?: Date;
  spanName?: string;
  model?: string;
  tool?: string;
  experiment?: string;
  arm?: string;
  errorOnly?: boolean;
}

/**
 * RP-1798, with `byRun`: the runs that match each filter, one trace-id set per
 * condition, so the conditions meet on the run and not on one span. A span condition (a tool, a
 * model, a service, a status...) keeps the runs with any span that meets it. The ranges read the
 * run: its duration (its representative span's, as `traceRollups`), its tokens and its cost
 * summed over its spans. "Failed only" is the shared failed-run rule (`run-status-sql.ts`).
 */
function runMemberships(projectId: string, filters: RunMembershipFilters, db: TraceQueriesDb) {
  const timeWindow = and(
    filters.since ? gte(otelSpans.startedAt, filters.since) : undefined,
    filters.until ? lt(otelSpans.startedAt, filters.until) : undefined,
  );
  const toolName = sql<string | null>`${otelSpans.attributes} ->> 'gen_ai.tool.name'`;
  const environment = sql<
    string | null
  >`coalesce(${otelSpans.attributes} ->> 'deployment.environment.name', ${otelSpans.attributes} ->> 'deployment.environment')`;
  const spanConditions = [
    filters.spanName !== undefined ? containsText(otelSpans.name, filters.spanName) : undefined,
    filters.model !== undefined ? containsText(otelSpans.model, filters.model) : undefined,
    filters.tool !== undefined ? containsText(toolName, filters.tool) : undefined,
    filters.experiment !== undefined
      ? containsText(otelSpans.experimentName, filters.experiment)
      : undefined,
    filters.arm !== undefined ? containsText(otelSpans.experimentArm, filters.arm) : undefined,
    filters.services?.length ? inArray(otelSpans.serviceName, [...filters.services]) : undefined,
    filters.names?.length ? inArray(otelSpans.name, [...filters.names]) : undefined,
    filters.statuses?.length ? inArray(otelSpans.statusCode, [...filters.statuses]) : undefined,
    filters.kinds?.length ? inArray(otelSpans.kind, [...filters.kinds]) : undefined,
    filters.environments?.length ? inArray(environment, [...filters.environments]) : undefined,
    filters.models?.length ? inArray(otelSpans.model, [...filters.models]) : undefined,
    filters.experiments?.length
      ? inArray(otelSpans.experimentName, [...filters.experiments])
      : undefined,
    filters.arms?.length ? inArray(otelSpans.experimentArm, [...filters.arms]) : undefined,
  ].filter((condition) => condition !== undefined);
  const memberships: SQLWrapper[] = spanConditions.map((condition) =>
    db
      .select({ traceId: otelSpans.traceId })
      .from(otelSpans)
      .where(and(eq(otelSpans.projectId, projectId), timeWindow, condition))
      .groupBy(otelSpans.traceId),
  );

  // The run's representative span, as `traceRollups` picks it: its first root, else its first span.
  const representative = (column: SQLWrapper) =>
    sql`coalesce((array_agg(${column} order by ${otelSpans.startedAt}, ${otelSpans.spanId}) filter (where ${otelSpans.parentSpanId} is null))[1], (array_agg(${column} order by ${otelSpans.startedAt}, ${otelSpans.spanId}))[1])`;
  const duration = sql<number>`${representative(otelSpans.durationMs)}`;
  const tokens = sql<number>`coalesce(sum(coalesce(${otelSpans.inputTokens}, 0) + coalesce(${otelSpans.outputTokens}, 0)), 0)`;
  const cost = sql<number>`coalesce(sum(${otelSpans.costUsd}), 0)::float8`;
  const failed = sql`(coalesce(${representative(rootFailedSql(otelSpans.statusCode, otelSpans.attributes))}, false) or ${lastModelCallFailedSql(otelSpans)})`;
  const runConditions = [
    filters.minDurationMs !== undefined ? gte(duration, filters.minDurationMs) : undefined,
    filters.maxDurationMs !== undefined ? lte(duration, filters.maxDurationMs) : undefined,
    filters.minTokens !== undefined ? gte(tokens, filters.minTokens) : undefined,
    filters.maxTokens !== undefined ? lte(tokens, filters.maxTokens) : undefined,
    filters.minCostUsd !== undefined ? gte(cost, filters.minCostUsd) : undefined,
    filters.maxCostUsd !== undefined ? lte(cost, filters.maxCostUsd) : undefined,
    filters.errorOnly ? failed : undefined,
  ].filter((condition) => condition !== undefined);
  if (runConditions.length > 0) {
    memberships.push(
      db
        .select({ traceId: otelSpans.traceId })
        .from(otelSpans)
        .where(and(eq(otelSpans.projectId, projectId), timeWindow))
        .groupBy(otelSpans.traceId)
        .having(and(...runConditions)),
    );
  }
  return memberships;
}

/** The spans of a window: those that start in it, or all of the traces whose rollup does. */
function spanWindow(
  projectId: string,
  { since, until, summaryWindow }: Pick<ListTracesOptions, "since" | "until" | "summaryWindow">,
  spans: { startedAt: AnyPgColumn; traceId: AnyPgColumn } = otelSpans,
) {
  if (!summaryWindow || !since || !until)
    return and(
      since ? gte(spans.startedAt, since) : undefined,
      until ? lt(spans.startedAt, until) : undefined,
    );
  return sql`${spans.traceId} in (select s.trace_id from otel_trace_summaries s
    where s.project_id = ${projectId}
      and s.started_at >= ${since.toISOString()}::timestamptz
      and s.started_at < ${until.toISOString()}::timestamptz)`;
}

/**
 * Whether a summary has what `spanRollups` gives for these options. It has no root name. Its
 * `run_failed` is not used: a backfill can later add span attributes, which that rule reads.
 */
function summariesAnswer(options: ListTracesOptions): boolean {
  return !options.rootName && !options.byRun && !options.summaryWindow;
}

/** `traceRollups` with the traces off their summaries, and the traces of `gaps` off their spans. */
function summaryTraceRollups(
  projectId: string,
  window: TraceWindow,
  gaps: readonly string[],
  db: TraceQueriesDb,
) {
  const summaries = db
    .select({
      traceId: otelTraceSummaries.traceId,
      // Not in a summary (`summariesAnswer`).
      rootName: sql<string>`null::text`.as("root_name"),
      startedAt: sql<Date>`${otelTraceSummaries.startedAt}`.as("started_at"),
      durationMs: sql<number>`${otelTraceSummaries.durationMs}`.as("duration_ms"),
      hasError: sql<number>`${otelTraceSummaries.rootError}::int`.as("has_error"),
      hasFailedSpan: sql<number>`${otelTraceSummaries.hasError}::int`.as("has_failed_span"),
      inputTokens: sql<number>`${otelTraceSummaries.inputTokens}::float8`.as("input_tokens"),
      outputTokens: sql<number>`${otelTraceSummaries.outputTokens}::float8`.as("output_tokens"),
      costUsd: sql<string>`${otelTraceSummaries.costUsd}`.as("cost_usd"),
    })
    .from(otelTraceSummaries)
    .where(
      and(
        summaryWindow(projectId, window),
        gaps.length > 0 ? not(isOneOf(otelTraceSummaries.traceId, gaps)) : undefined,
      ),
    );
  if (gaps.length === 0) return summaries.as("trace_rollups");
  return unionAll(summaries, spanRollups(projectId, window, { traceIds: gaps }, db)).as(
    "trace_rollups",
  );
}

/**
 * One row per trace of the window, off its spans: by trace id, or, past `maxWindowTraceIds`, from
 * a scan of the window's spans and the other spans of the traces that cross its edges. Too many of
 * those, or a window of summaries: by trace id, every one of them.
 */
async function traceRollups(
  projectId: string,
  window: RollupWindow,
  db: TraceQueriesDb,
  limits: TraceRollupLimits = TRACE_ROLLUP_LIMITS,
): Promise<ReturnType<typeof summaryTraceRollups>> {
  const traceIds = await windowTraceIds(projectId, window, db, limits.maxWindowTraceIds);
  if (traceIds) return spanRollups(projectId, window, { traceIds }, db).as("trace_rollups");
  const crossing = window.summaryWindow ? null : await crossingTraces(projectId, window, db);
  const scope: RollupSpans = crossing
    ? { crossing }
    : { traceIds: (await windowTraceIds(projectId, window, db, null)) ?? [] };
  return spanRollups(projectId, window, scope, db).as("trace_rollups");
}

/** The traces with a span in the window; null when there are more than `limit`. */
async function windowTraceIds(
  projectId: string,
  window: RollupWindow,
  db: TraceQueriesDb,
  limit: number | null,
): Promise<string[] | null> {
  const query = db
    .select({ traceId: otelSpans.traceId })
    .from(otelSpans)
    .where(and(eq(otelSpans.projectId, projectId), spanWindow(projectId, window)))
    .groupBy(otelSpans.traceId);
  const spans = (limit === null ? query : query.limit(limit + 1)).as("window_traces");
  const [row] = await db
    .select({ traceIds: sql<string[]>`coalesce(array_agg(${spans.traceId}), '{}')` })
    .from(spans);
  const traceIds = row?.traceIds ?? [];
  return limit !== null && traceIds.length > limit ? null : traceIds;
}

type RollupWindow = TraceWindow & Pick<ListTracesOptions, "summaryWindow"> & RunRuleOptions;

/**
 * Which spans `spanRollups` reads: those of `traceIds`, or those of the window and of `crossing`.
 * The second never reads by every trace id of the window, and needs a window of span times.
 */
type RollupSpans = { traceIds: readonly string[] } | { crossing: readonly string[] };

/**
 * The traces of `scope` that the window has, one row each.
 *
 * One scan and one `group by`, with no join. The planner expects one row from each scan of a
 * project that its statistics do not know yet. It then joins such scans with nested loops, and the
 * time grows with the square of the spans: 47 s for a new project of 560 runs.
 */
function spanRollups(
  projectId: string,
  window: RollupWindow,
  scope: RollupSpans,
  db: TraceQueriesDb,
) {
  const inWindow =
    window.summaryWindow && "traceIds" in scope ? sql`true` : spanWindow(projectId, window);
  const isRoot = isNull(otelSpans.parentSpanId);
  // A trace's representative: its first root in the window, else its first span there.
  const ofFirst = <T>(column: SQLWrapper) =>
    sql<T>`(array_agg(${column} order by (${isRoot} and ${inWindow}) desc, (${inWindow}) desc, ${otelSpans.startedAt}, ${otelSpans.spanId}))[1]`;
  // RP-1797: with `byRun` the run failed by the shared rule (`run-status-sql.ts`),
  // else its representative (root) span reports an error (AOBS-3). The shared rule opens the
  // `attributes`, which Postgres stores out of line: only those of the representative, by its key.
  // cross-project: the id is of a span that this query read in its project.
  const failed = window.byRun
    ? sql`((select ${rootFailedSql(sql`r.status_code`, sql`r.attributes`)} from otel_spans r where r.id = ${ofFirst(otelSpans.id)}) or ${lastModelCallFailedSql(otelSpans)})`
    : sql`${ofFirst(otelSpans.statusCode)} = 2`;
  const fields = {
    traceId: otelSpans.traceId,
    rootName: ofFirst<string>(otelSpans.name).as("root_name"),
    startedAt: ofFirst<Date>(otelSpans.startedAt).as("started_at"),
    durationMs: ofFirst<number>(otelSpans.durationMs).as("duration_ms"),
    // 1 when the run is an error. A failed step the agent recovered from does not fail the run.
    hasError: sql<number>`(case when ${failed} then 1 else 0 end)::int`.as("has_error"),
    // 1 when any span of the run reports an error, recovered from or not.
    hasFailedSpan:
      sql<number>`(case when bool_or(${otelSpans.statusCode} = 2) then 1 else 0 end)::int`.as(
        "has_failed_span",
      ),
    inputTokens: sql<number>`coalesce(sum(${otelSpans.inputTokens}), 0)::float8`.as("input_tokens"),
    outputTokens: sql<number>`coalesce(sum(${otelSpans.outputTokens}), 0)::float8`.as(
      "output_tokens",
    ),
    costUsd: sql<string>`coalesce(sum(${otelSpans.costUsd}), 0)`.as("cost_usd"),
  };
  const query =
    "traceIds" in scope
      ? db
          .select(fields)
          .from(otelSpans)
          .where(
            and(eq(otelSpans.projectId, projectId), isOneOf(otelSpans.traceId, scope.traceIds)),
          )
          .$dynamic()
      : db
          .select(fields)
          .from(windowSpans(projectId, window, scope.crossing, db))
          .$dynamic();
  return query.groupBy(otelSpans.traceId).having(
    // A trace whose roots all start outside the window is not in it.
    sql`bool_or(${isRoot} and ${inWindow}) or (bool_or(${inWindow}) and not bool_or(${isRoot}))`,
  );
}

/**
 * The spans of the window and the other spans of `crossing`, as `otel_spans`: the columns of
 * `spanRollups`, so that its expressions read them. Two scans, one bounded by the span times.
 */
function windowSpans(
  projectId: string,
  window: RollupWindow,
  crossing: readonly string[],
  db: TraceQueriesDb,
) {
  const columns = {
    id: otelSpans.id,
    traceId: otelSpans.traceId,
    spanId: otelSpans.spanId,
    parentSpanId: otelSpans.parentSpanId,
    name: otelSpans.name,
    spanClass: otelSpans.spanClass,
    startedAt: otelSpans.startedAt,
    durationMs: otelSpans.durationMs,
    statusCode: otelSpans.statusCode,
    inputTokens: otelSpans.inputTokens,
    outputTokens: otelSpans.outputTokens,
    costUsd: otelSpans.costUsd,
  };
  const inWindow = spanWindow(projectId, window);
  return unionAll(
    db
      .select(columns)
      .from(otelSpans)
      .where(and(eq(otelSpans.projectId, projectId), inWindow)),
    db
      .select(columns)
      .from(otelSpans)
      .where(
        and(
          eq(otelSpans.projectId, projectId),
          isOneOf(otelSpans.traceId, crossing),
          not(inWindow ?? sql`true`),
        ),
      ),
  ).as("otel_spans");
}

/**
 * Whether a summary row is an error: its root span reports one (AOBS-3). A row
 * written before `root_error` existed has none: it counts by any span until it
 * is recomputed.
 */
function summaryIsError() {
  return sql`coalesce(${otelTraceSummaries.rootError}, ${otelTraceSummaries.hasError})`;
}

/** Window predicate for the summary reads, riding `(project_id, started_at)`. */
function summaryWindow(projectId: string, window: TraceWindow) {
  return and(
    eq(otelTraceSummaries.projectId, projectId),
    gte(otelTraceSummaries.startedAt, window.since),
    lt(otelTraceSummaries.startedAt, window.until),
  );
}

/**
 * Shared by the live and summary KPI reads so the two can never drift in how
 * they derive the rate, the token total, or the empty-window nulls.
 */
function toTraceKpis(row: TraceKpiRow | undefined): TraceKpis {
  const traceCount = row?.traceCount ?? 0;
  const errorTraceCount = row?.errorTraceCount ?? 0;
  const inputTokens = row?.inputTokens ?? 0;
  const outputTokens = row?.outputTokens ?? 0;

  return {
    traceCount,
    errorTraceCount,
    errorRate: traceCount === 0 ? 0 : errorTraceCount / traceCount,
    averageLatencyMs: row?.averageLatencyMs ?? null,
    p50LatencyMs: row?.p50LatencyMs ?? null,
    p95LatencyMs: row?.p95LatencyMs ?? null,
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    costUsd: Number(row?.costUsd ?? 0),
  };
}

function toTraceDailyAggregate(row: TraceDailyRow): TraceDailyAggregate {
  return {
    ...row,
    totalTokens: row.inputTokens + row.outputTokens,
    costUsd: Number(row.costUsd),
  };
}

function dateOrNull(value: Date | string | null | undefined): Date | null {
  if (value == null) return null;
  return value instanceof Date ? value : new Date(value);
}

// The exact character set JavaScript's `String.prototype.trim()` strips, so the
// SQL blank filter below and the JS backstop in `getTraceFacets` agree on what a
// "blank" facet value is. Enumerated explicitly (not POSIX `[[:space:]]`, whose
// non-ASCII coverage is locale-dependent) so an exotic-whitespace-only value —
// NBSP, BOM, ideographic space — is dropped *before* ranking rather than
// consuming a top-N slot and shoving out a real value.
const TRIM_WHITESPACE_CHARS =
  "\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680" +
  "\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a" +
  "\u2028\u2029\u202f\u205f\u3000\ufeff";

async function countFacetValues(
  projectId: string,
  options: TraceFacetOptions,
  dimensions: readonly TraceFacetDimension[],
  db: TraceQueriesDb,
  omittedFacet?: TraceFacetKey,
): Promise<TraceFacetCountRow[]> {
  // Aliased so the ranking layer below can reference them as subquery columns.
  const facet = sql<TraceFacetKey>`case ${sql.join(
    dimensions.map(([key, expression]) => sql`when grouping(${expression}) = 0 then ${key}`),
    sql.raw(" "),
  )} end`.as("facet");
  const value = sql<string | null>`case ${sql.join(
    dimensions.map(([, expression]) => sql`when grouping(${expression}) = 0 then ${expression}`),
    sql.raw(" "),
  )} end`.as("value");
  // RP-1798: with `byRun` a value counts the runs that have it, not their spans.
  const count = (
    options.byRun
      ? sql<number>`count(distinct ${otelSpans.traceId})::int`
      : sql<number>`count(*)::int`
  ).as("count");

  // Single grouped scan across every dimension (grouping sets), then keep only
  // the top `TRACE_FACET_VALUE_LIMIT` values per facet *inside SQL* — a
  // high-cardinality dimension (span/tool name) must not ship an unbounded row
  // set over the wire in a read whose whole point is speed. Null/blank values
  // are dropped before ranking so they never consume a slot, mirroring the
  // JS-side skip in `getTraceFacets`.
  const counted = db
    .select({ facet, value, count })
    .from(otelSpans)
    .where(
      and(
        eq(otelSpans.projectId, projectId),
        options.byRun
          ? runFacetFilter(projectId, options, db, omittedFacet)
          : spanFacetFilter(options, omittedFacet),
      ),
    )
    .groupBy(
      sql`grouping sets (${sql.join(
        dimensions.map(([, expression]) => sql`(${expression})`),
        sql`, `,
      )})`,
    )
    .as("facet_counts");

  const ranked = db
    .select({
      facet: counted.facet,
      value: counted.value,
      count: counted.count,
      rank: sql<number>`row_number() over (partition by ${counted.facet} order by ${counted.count} desc, ${counted.value} asc)`.as(
        "facet_rank",
      ),
    })
    .from(counted)
    .where(
      sql`${counted.value} is not null and btrim(${counted.value}, ${TRIM_WHITESPACE_CHARS}) <> ''`,
    )
    .as("ranked_facets");

  return db
    .select({ facet: ranked.facet, value: ranked.value, count: ranked.count })
    .from(ranked)
    .where(lte(ranked.rank, TRACE_FACET_VALUE_LIMIT))
    .orderBy(asc(ranked.facet), desc(ranked.count), asc(ranked.value));
}

/**
 * The facets' filter with `byRun`: the counted span is in the window (and a root when
 * the scope says so), and its run matches every other filter (`runMemberships`). A facet's own
 * picks are left out, so its other values stay in view.
 */
function runFacetFilter(
  projectId: string,
  options: TraceFacetOptions,
  db: TraceQueriesDb,
  omittedFacet?: TraceFacetKey,
) {
  const filters: RunMembershipFilters = {
    since: options.since,
    until: options.until,
    spanName: options.name,
    model: options.model,
    tool: omittedFacet === "tool" ? undefined : options.tool,
    experiment: options.experiment,
    arm: options.arm,
    errorOnly: options.errorOnly,
    services: omittedFacet === "service" ? undefined : options.services,
    names: omittedFacet === "name" ? undefined : options.names,
    statuses: omittedFacet === "status" ? undefined : options.statuses,
    kinds: omittedFacet === "kind" ? undefined : options.kinds,
    environments: omittedFacet === "environment" ? undefined : options.environments,
    models: omittedFacet === "model" ? undefined : options.models,
    experiments: omittedFacet === "experiment" ? undefined : options.experiments,
    arms: omittedFacet === "arm" ? undefined : options.arms,
    minDurationMs: options.minDurationMs,
    maxDurationMs: options.maxDurationMs,
    minTokens: options.minTokens,
    maxTokens: options.maxTokens,
    minCostUsd: options.minCostUsd,
    maxCostUsd: options.maxCostUsd,
  };
  return and(
    options.since ? gte(otelSpans.startedAt, options.since) : undefined,
    options.until ? lt(otelSpans.startedAt, options.until) : undefined,
    options.scope === "root" ? isNull(otelSpans.parentSpanId) : undefined,
    agentDimensionFilter(options),
    ...runMemberships(projectId, filters, db).map((ids) => inArray(otelSpans.traceId, ids)),
  );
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

function spanFacetFilter(options: TraceFacetOptions, omittedFacet?: TraceFacetKey) {
  const toolName = sql<string | null>`${otelSpans.attributes} ->> 'gen_ai.tool.name'`;
  const environment = sql<
    string | null
  >`coalesce(${otelSpans.attributes} ->> 'deployment.environment.name', ${otelSpans.attributes} ->> 'deployment.environment')`;
  const totalTokens = sql<number>`coalesce(${otelSpans.inputTokens}, 0) + coalesce(${otelSpans.outputTokens}, 0)`;
  const costUsd = sql<number>`coalesce(${otelSpans.costUsd}, 0)::float8`;

  return and(
    options.since ? gte(otelSpans.startedAt, options.since) : undefined,
    options.until ? lt(otelSpans.startedAt, options.until) : undefined,
    options.scope === "root" ? isNull(otelSpans.parentSpanId) : undefined,
    options.name ? containsText(otelSpans.name, options.name) : undefined,
    options.model ? containsText(otelSpans.model, options.model) : undefined,
    omittedFacet !== "tool" && options.tool ? containsText(toolName, options.tool) : undefined,
    options.experiment ? containsText(otelSpans.experimentName, options.experiment) : undefined,
    options.arm ? containsText(otelSpans.experimentArm, options.arm) : undefined,
    options.errorOnly ? eq(otelSpans.statusCode, 2) : undefined,
    agentDimensionFilter(options),
    omittedFacet !== "service" && options.services?.length
      ? inArray(otelSpans.serviceName, [...options.services])
      : undefined,
    omittedFacet !== "name" && options.names?.length
      ? inArray(otelSpans.name, [...options.names])
      : undefined,
    omittedFacet !== "status" && options.statuses?.length
      ? inArray(otelSpans.statusCode, [...options.statuses])
      : undefined,
    omittedFacet !== "kind" && options.kinds?.length
      ? inArray(otelSpans.kind, [...options.kinds])
      : undefined,
    omittedFacet !== "environment" && options.environments?.length
      ? inArray(environment, [...options.environments])
      : undefined,
    omittedFacet !== "model" && options.models?.length
      ? inArray(otelSpans.model, [...options.models])
      : undefined,
    omittedFacet !== "experiment" && options.experiments?.length
      ? inArray(otelSpans.experimentName, [...options.experiments])
      : undefined,
    omittedFacet !== "arm" && options.arms?.length
      ? inArray(otelSpans.experimentArm, [...options.arms])
      : undefined,
    options.minDurationMs !== undefined
      ? gte(otelSpans.durationMs, options.minDurationMs)
      : undefined,
    options.maxDurationMs !== undefined
      ? lte(otelSpans.durationMs, options.maxDurationMs)
      : undefined,
    options.minTokens !== undefined ? gte(totalTokens, options.minTokens) : undefined,
    options.maxTokens !== undefined ? lte(totalTokens, options.maxTokens) : undefined,
    options.minCostUsd !== undefined ? gte(costUsd, options.minCostUsd) : undefined,
    options.maxCostUsd !== undefined ? lte(costUsd, options.maxCostUsd) : undefined,
  );
}

function hasTraceFacetFilters(options: TraceFacetFilters): boolean {
  return Boolean(
    options.services?.length ||
      options.names?.length ||
      options.statuses?.length ||
      options.kinds?.length ||
      options.environments?.length ||
      options.models?.length ||
      options.experiments?.length ||
      options.arms?.length ||
      options.minDurationMs !== undefined ||
      options.maxDurationMs !== undefined ||
      options.minTokens !== undefined ||
      options.maxTokens !== undefined ||
      options.minCostUsd !== undefined ||
      options.maxCostUsd !== undefined,
  );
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

function operationSortExpression(
  sort: OperationSort,
  key: typeof otelSpans.name | typeof otelSpans.model | ReturnType<typeof sql<string | null>>,
  aggregates: {
    count: ReturnType<typeof sql<number>>;
    errorRate: ReturnType<typeof sql<number>>;
    p50: ReturnType<typeof sql<number>>;
    p95: ReturnType<typeof sql<number>>;
    p99: ReturnType<typeof sql<number>>;
    cost: ReturnType<typeof sql<number>>;
    tokens: ReturnType<typeof sql<number>>;
  },
) {
  switch (sort) {
    case "key":
      return key;
    case "errorRate":
      return aggregates.errorRate;
    case "p50":
      return aggregates.p50;
    case "p95":
      return aggregates.p95;
    case "p99":
      return aggregates.p99;
    case "cost":
      return aggregates.cost;
    case "tokens":
      return aggregates.tokens;
    case "count":
      return aggregates.count;
  }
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

/** A model call that reported tokens and stored no cost: its model has no price (RC-482). */
function unpricedCall() {
  return and(
    isNull(otelSpans.costUsd),
    isNotNull(otelSpans.model),
    or(isNotNull(otelSpans.inputTokens), isNotNull(otelSpans.outputTokens)),
  )!;
}
