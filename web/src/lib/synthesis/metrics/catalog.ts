import {
  type Aggregation,
  type Bucket,
  type Dimension,
  MEASURE_IDS,
  MEASURES,
  type MeasureId,
  type Query,
} from "@/lib/contracts/query";
import type { RqlContentAccess } from "@/lib/synthesis/rql/domain/content-access";
import type { TraceFilter } from "@/lib/synthesis/traces/trace-filters";

/**
 * The metric catalog: what a widget or an alert can measure. The query contract
 * (`contracts/query`) says what each measure allows; this adds how it reads and where it comes
 * from. Pure data, safe for the browser, so every form is built from it.
 */

/** `number`: a number column of an RQL query, of any scale (a rate, a cost, an average). */
export type MetricUnit = "count" | "ratio" | "ms" | "tokens" | "usd" | "score" | "number";

/** Where the numbers come from: one row per trace, one row per captured prompt, or one per scorer result. */
export type MetricSource = "traces" | "context" | "scores";

export interface MetricDefinition {
  id: MeasureId;
  label: string;
  description: string;
  unit: MetricUnit;
  source: MetricSource;
  /** The first one is the default. */
  aggregations: readonly Aggregation[];
  dimensions: readonly Dimension[];
  /** Whether trace filters apply. */
  filterable: boolean;
  /** The buckets the source can answer. */
  buckets: readonly Bucket[];
}

/** `until` is exclusive. A `ResolvedRange` fits. */
export interface QueryWindow {
  since: Date;
  until: Date;
}

/** What surrounds a query: the window it reads, and a filter that must match as well as its own. */
export interface QueryScope extends QueryWindow {
  /** Nothing for a measure that cannot be filtered. */
  filter?: TraceFilter;
  /**
   * What the window selects a metric's rows by: when they started (dashboards), or when they became
   * known (alerts). A trace is known when its summary was last written, a result when it was stored.
   */
  by?: "started" | "known";
  /**
   * Who reads. An alert rule's query of kind sql takes the reserved RQL path: a gate of its own
   * and a shorter timeout (`RQL_LIMITS.alertTimeoutMs`), so a busy dashboard never fails a rule.
   * `agent` is `run_rql`: its window is RQL's `maxWindowDays`, not the console's long range, and it
   * takes a gate of its own (`RQL_LIMITS.parallelQueriesPerProject`). Unset is the console.
   */
  purpose?: "alert" | "agent";
}

/**
 * The scope of a query that a person or an agent wrote: it also says what the reader may read of
 * captured text, in RQL text (kind sql) and in every other kind (`metrics/content-access.ts`).
 * Required, so that a new path cannot forget it.
 */
export interface SqlScope extends QueryScope {
  content: RqlContentAccess;
}

/** The scope a query of this kind runs under. */
export type ScopeOf<Q extends Query> = [Extract<Q, { kind: "sql" }>] extends [never]
  ? QueryScope
  : SqlScope;

/** The groups kept in a grouped result. */
export const METRIC_GROUP_LIMIT = 10;
/** A window up to this many days is read by the hour. */
export const HOURLY_WINDOW_DAYS = 3;
/** The longest window, in days: the trace ranges' own limit. */
export const MAX_METRIC_WINDOW_DAYS = 372;

const DAY_MS = 86_400_000;

const SCORER_METRIC = { source: "scores" } as const;

const READS: Readonly<
  Record<MeasureId, Pick<MetricDefinition, "description" | "unit" | "source">>
> = {
  trace_count: { source: "traces", unit: "count", description: "How many traces started." },
  error_rate: { source: "traces", unit: "ratio", description: "The share of traces that failed." },
  latency: { source: "traces", unit: "ms", description: "How long a trace took." },
  tokens: {
    source: "traces",
    unit: "tokens",
    description: "Input and output tokens of the traces.",
  },
  cost: { source: "traces", unit: "usd", description: "Model cost of the traces." },
  tool_call_count: {
    source: "traces",
    unit: "count",
    description: "Tool calls of a trace. A trace stored before the count existed is left out.",
  },
  step_count: {
    source: "traces",
    unit: "count",
    description:
      "Steps of a trace: its model calls. A trace stored before the count existed is left out.",
  },
  ttft: {
    source: "traces",
    unit: "ms",
    description:
      "Time to first token: the slowest of a trace's streamed model calls. A trace without one is left out.",
  },
  context_tokens: {
    source: "context",
    unit: "tokens",
    description: "Input tokens of the captured prompts, as on Overview.",
  },
  context_cost: {
    source: "context",
    unit: "usd",
    description: "Cost of the captured prompts, as on Overview.",
  },
  scorer_pass_rate: {
    ...SCORER_METRIC,
    unit: "ratio",
    description: "The share of results that passed, of the pass or fail scorers.",
  },
  scorer_average: {
    ...SCORER_METRIC,
    unit: "score",
    description: "The average result of the scorers that answer 1 to 5.",
  },
  scorer_count: {
    ...SCORER_METRIC,
    unit: "count",
    description: "How many results the scorers stored: one per scorer and trace.",
  },
};

/** The catalog in menu order. */
export const METRICS: readonly MetricDefinition[] = MEASURE_IDS.map((id) => ({
  id,
  ...MEASURES[id],
  ...READS[id],
}));

/** Nothing happened is 0 for an amount, and no answer for a ratio, an average or a percentile. */
export function nothingIsZero(aggregation: Aggregation): boolean {
  return aggregation === "count" || aggregation === "sum";
}

export function getMetric(id: string): MetricDefinition | null {
  return METRICS.find((metric) => metric.id === id) ?? null;
}

/** The bucket of a window: hours for a few days, else days, within what the metric can answer. */
export function metricBucket(metric: MetricDefinition, window: QueryWindow): Bucket {
  const days = (window.until.getTime() - window.since.getTime()) / DAY_MS;
  const bucket: Bucket = days <= HOURLY_WINDOW_DAYS ? "hour" : "day";
  return metric.buckets.includes(bucket) ? bucket : metric.buckets[0];
}
