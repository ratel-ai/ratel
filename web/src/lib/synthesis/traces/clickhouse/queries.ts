import type { ClickHouseClient } from "@clickhouse/client";
import { GEN_AI } from "@/lib/ingest/otlp/constants";
import type { OtelSpan } from "@/lib/ingest/otlp/schema";
import {
  all,
  and,
  type ChSql,
  ch,
  chRows,
  fromChDateTime,
  join,
  or,
  param,
  raw,
} from "@/lib/platform/clickhouse/read-sql";
import { isAgentDimension } from "../agent-dimensions";
import type {
  ListOperationsOptions,
  ListSpansOptions,
  ListTracesOptions,
  OperationAggregate,
  RunRuleOptions,
  TraceAggregateSummary,
  TraceAggregateVolume,
  TraceDailyAggregate,
  TraceFacetKey,
  TraceFacetOptions,
  TraceKpis,
  TraceLifecycleEvent,
  TraceSummary,
  TraceVolumeOptions,
  TraceWindow,
} from "../queries";
import { AI_SDK_RUN_SPANS } from "../top-span";
import { isUnpricedCall } from "../v2/cost-label";
import {
  agentDimensionExpression,
  agentDimensionFilter,
  attr,
  containsText,
  durationWithoutHumanWait,
  environment,
  lastModelCallFailed,
  representative,
  rolledUpToolName,
  rootFailed,
  runAttributeOf,
  runRoots,
  toolName,
} from "./span-sql";
import { type CommitTraces, traceFilterCondition } from "./trace-filter-sql";

/**
 * The trace reads of `../queries.ts` on ClickHouse (ADR-0025), from the `spans`, `logs` and
 * `traces` tables. A read uses `FINAL`, so it sees one row per key and no deleted row. The
 * functions of `../queries.ts` call these and shape their results.
 */

type Db = ClickHouseClient;
type Window = Pick<
  ListTracesOptions,
  "since" | "until" | "summaryWindow" | "traceIds" | "missingParentRuns"
>;

/**
 * The spans of a window: those that start in it, or all of the traces whose rollup does. Of the
 * named traces only, when the read names them.
 */
function spanWindow(projectId: string, { since, until, summaryWindow, traceIds }: Window) {
  const named = namedTraces(traceIds);
  if (!summaryWindow || !since || !until) {
    return and(named, since && ch`started_at >= ${since}`, until && ch`started_at < ${until}`);
  }
  return and(
    named,
    ch`trace_id IN (SELECT trace_id FROM traces FINAL
    WHERE project_id = ${projectId} AND started_at >= ${since} AND started_at < ${until})`,
  );
}

function namedTraces(traceIds: readonly string[] | undefined) {
  return traceIds && ch`trace_id IN ${param([...traceIds], "Array(String)")}`;
}

/** The spans with these ids: a pair, as a span id alone can repeat in another trace. */
function namedSpans(keys: ListSpansOptions["spanKeys"]) {
  if (!keys) return undefined;
  const traceIds = param(
    keys.map(({ traceId }) => traceId),
    "Array(String)",
  );
  const spanIds = param(
    keys.map(({ spanId }) => spanId),
    "Array(String)",
  );
  return ch`trace_id IN ${traceIds} AND has(arrayZip(${traceIds}, ${spanIds}), (trace_id, span_id))`;
}

function timeWindow({ since, until }: { since?: Date; until?: Date }) {
  return and(since && ch`started_at >= ${since}`, until && ch`started_at < ${until}`);
}

/** The trace ids of the spans that match `condition`. */
function tracesWith(projectId: string, condition: ChSql | undefined): ChSql {
  return ch`trace_id IN (SELECT trace_id FROM spans FINAL WHERE project_id = ${projectId} AND ${all(condition)})`;
}

/** The representative's columns, in the order of `REP_COLUMNS`. */
function representativeTuple(): ChSql {
  return ch`tuple(span_id, name, started_at, ended_at, duration_ms, status_code, service_name,
    experiment_name, experiment_arm, ${rootFailed()})`;
}

/** The `rep_*` columns, from the tuple `r`. */
const REP_COLUMNS = raw(`tupleElement(r, 1) AS rep_span_id, tupleElement(r, 2) AS rep_name,
      tupleElement(r, 3) AS rep_started_at, tupleElement(r, 4) AS rep_ended_at,
      tupleElement(r, 5) AS rep_duration_ms, tupleElement(r, 6) AS rep_status_code,
      tupleElement(r, 7) AS rep_service_name, tupleElement(r, 8) AS rep_experiment_name,
      tupleElement(r, 9) AS rep_experiment_arm, toBool(tupleElement(r, 10)) AS rep_root_failed`);

/**
 * One representative span per trace of the window (`listTraces`): the earliest in-window root, or
 * for a trace with no root anywhere, its earliest in-window span. A trace whose root is outside the
 * window is left out. Columns are `rep_*`. With `missingParentRuns`, a trace with no root reads as
 * `rootlessRepresentatives` says, and `rep_top_received` is there too.
 */
function representatives(projectId: string, window: Window): ChSql {
  const tuple = representativeTuple();
  const inWindow = all(spanWindow(projectId, window));
  const rooted = ch`SELECT trace_id FROM spans FINAL WHERE project_id = ${projectId} AND parent_span_id IS NULL
        AND ${all(namedTraces(window.traceIds))}`;
  if (window.missingParentRuns) {
    return ch`SELECT trace_id, ${REP_COLUMNS}, true AS rep_top_received
    FROM (
      SELECT trace_id, argMin(${tuple}, tuple(started_at, span_id)) AS r
      FROM spans FINAL
      WHERE project_id = ${projectId} AND parent_span_id IS NULL AND ${inWindow}
      GROUP BY trace_id
    )
    UNION ALL ${rootlessRepresentatives(projectId, inWindow, rooted)}`;
  }
  return ch`SELECT trace_id, ${REP_COLUMNS}
    FROM (
      SELECT trace_id, countIf(parent_span_id IS NULL) AS roots,
        if(roots > 0,
          argMinIf(${tuple}, tuple(started_at, span_id), parent_span_id IS NULL),
          argMin(${tuple}, tuple(started_at, span_id))) AS r
      FROM spans FINAL
      WHERE project_id = ${projectId} AND ${inWindow}
      GROUP BY trace_id
    )
    WHERE roots > 0 OR trace_id NOT IN (${rooted})`;
}

/**
 * The representatives of the traces with no root: `topAgentSpan` in SQL, else the first span. The
 * start, the end and the duration are those of all the trace's spans, as on the run page.
 */
function rootlessRepresentatives(projectId: string, inWindow: ChSql, rooted: ChSql): ChSql {
  const agent = ch`(name IN ${[...AI_SDK_RUN_SPANS]} OR startsWith(coalesce(${attr(GEN_AI.operationName)}, ''), 'invoke_'))`;
  return ch`SELECT trace_id, ${REP_COLUMNS}, top_received AS rep_top_received
    FROM (
      SELECT trace_id,
        arrayFilter(parent -> NOT has(ids, parent), parents) AS missing,
        arrayFilter(a -> has(missing, tupleElement(a, 3)), agents) AS tops,
        length(missing) = 1 AND notEmpty(tops) AS top_received,
        if(top_received, tupleElement(tops[1], 4), first_span) AS f,
        tuple(tupleElement(f, 1), tupleElement(f, 2), first_at, last_at,
          dateDiff('microsecond', first_at, last_at) / 1000, tupleElement(f, 6), tupleElement(f, 7),
          tupleElement(f, 8), tupleElement(f, 9), tupleElement(f, 10)) AS r
      FROM (
        SELECT trace_id, groupUniqArray(span_id) AS ids,
          groupUniqArray(assumeNotNull(parent_span_id)) AS parents,
          min(started_at) AS first_at, max(ended_at) AS last_at,
          argMin(${representativeTuple()}, tuple(started_at, span_id)) AS first_span,
          arraySort(a -> tuple(tupleElement(a, 1), tupleElement(a, 2)), groupArrayIf(
            tuple(started_at, span_id, assumeNotNull(parent_span_id), ${representativeTuple()}),
            ${agent})) AS agents
        FROM spans FINAL
        WHERE project_id = ${projectId} AND ${inWindow} AND trace_id NOT IN (${rooted})
        GROUP BY trace_id
      )
    )`;
}

/** The membership conditions of `traceMembershipSubqueries` and `runMemberships`, on `trace_id`. */
function traceMemberships(projectId: string, options: ListTracesOptions): ChSql[] {
  const window = timeWindow(options);
  const out: ChSql[] = [];
  if (options.conversation) {
    out.push(
      tracesWith(
        projectId,
        and(
          window,
          // Or the id that a key of the project's own mapping gave (ADR-0026).
          ch`(${attr(GEN_AI.conversationId)} = ${options.conversation}
            OR (session_key_rank IS NOT NULL AND session_id = ${options.conversation}))`,
        ),
      ),
    );
  }
  if (options.unifiedRunStatus) {
    return [...out, ...runMemberships(projectId, options)];
  }
  if (options.spanName !== undefined || options.model !== undefined || options.tool !== undefined) {
    out.push(
      tracesWith(
        projectId,
        and(
          window,
          options.spanName !== undefined && containsText(raw("name"), options.spanName),
          options.model !== undefined && containsText(raw("model"), options.model),
          options.tool !== undefined && containsText(toolName, options.tool),
        ),
      ),
    );
  }
  if (options.errorOnly) out.push(tracesWith(projectId, and(window, raw("status_code = 2"))));
  if (options.experiment !== undefined || options.arm !== undefined) {
    out.push(
      tracesWith(
        projectId,
        and(
          window,
          options.experiment !== undefined &&
            containsText(raw("experiment_name"), options.experiment),
          options.arm !== undefined && containsText(raw("experiment_arm"), options.arm),
        ),
      ),
    );
  }
  if (hasTraceFacetFilters(options)) {
    out.push(
      tracesWith(
        projectId,
        spanFacetFilter(projectId, {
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
    );
  }
  return out;
}

type RunMembershipFilters = Omit<TraceFacetOptions, "scope" | "name" | keyof RunRuleOptions> & {
  spanName?: string;
  missingParentRuns?: boolean;
};

/** `runMemberships`: one trace-id condition per filter, so the filters meet on the run. */
function runMemberships(projectId: string, filters: RunMembershipFilters): ChSql[] {
  const window = timeWindow(filters);
  const spanConditions = [
    filters.spanName !== undefined ? containsText(raw("name"), filters.spanName) : undefined,
    filters.model !== undefined ? containsText(raw("model"), filters.model) : undefined,
    filters.tool !== undefined ? containsText(toolName, filters.tool) : undefined,
    filters.experiment !== undefined
      ? containsText(raw("experiment_name"), filters.experiment)
      : undefined,
    filters.arm !== undefined ? containsText(raw("experiment_arm"), filters.arm) : undefined,
    filters.services?.length ? ch`service_name IN ${[...filters.services]}` : undefined,
    filters.names?.length ? ch`name IN ${[...filters.names]}` : undefined,
    filters.statuses?.length ? ch`status_code IN ${[...filters.statuses]}` : undefined,
    filters.kinds?.length ? ch`kind IN ${[...filters.kinds]}` : undefined,
    filters.environments?.length ? ch`${environment} IN ${[...filters.environments]}` : undefined,
    filters.models?.length ? ch`model IN ${[...filters.models]}` : undefined,
    filters.experiments?.length ? ch`experiment_name IN ${[...filters.experiments]}` : undefined,
    filters.arms?.length ? ch`experiment_arm IN ${[...filters.arms]}` : undefined,
  ].filter((condition) => condition !== undefined);
  const memberships = spanConditions.map((condition) =>
    tracesWith(projectId, and(window, condition)),
  );

  // With `missingParentRuns`, the duration and the failure are those the list shows.
  const listed = (condition: ChSql) =>
    ch`trace_id IN (SELECT trace_id FROM (${representatives(projectId, filters)}) WHERE ${condition})`;
  const duration = filters.missingParentRuns
    ? raw("rep_duration_ms")
    : representative(raw("duration_ms"));
  const durationCondition = and(
    filters.minDurationMs !== undefined && ch`${duration} >= ${filters.minDurationMs}`,
    filters.maxDurationMs !== undefined && ch`${duration} <= ${filters.maxDurationMs}`,
  );
  const topFailed = filters.missingParentRuns
    ? listed(raw("rep_root_failed"))
    : ch`coalesce(${representative(rootFailed())}, false)`;
  const tokens = raw("sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0))");
  const cost = raw("toFloat64(coalesce(sum(cost_usd), 0))");
  const failed = ch`(${topFailed} OR ${lastModelCallFailed()})`;
  const runConditions = and(
    durationCondition &&
      (filters.missingParentRuns ? listed(durationCondition) : durationCondition),
    filters.minTokens !== undefined && ch`${tokens} >= ${filters.minTokens}`,
    filters.maxTokens !== undefined && ch`${tokens} <= ${filters.maxTokens}`,
    filters.minCostUsd !== undefined && ch`${cost} >= ${filters.minCostUsd}`,
    filters.maxCostUsd !== undefined && ch`${cost} <= ${filters.maxCostUsd}`,
    filters.errorOnly && failed,
  );
  if (runConditions) {
    memberships.push(
      ch`trace_id IN (SELECT trace_id FROM spans FINAL WHERE project_id = ${projectId} AND ${all(window)}
        GROUP BY trace_id HAVING ${runConditions})`,
    );
  }
  return memberships;
}

/** The facet filter of a span (`spanFacetFilter`), without the picks of `omittedFacet`. */
function spanFacetFilter(
  projectId: string,
  options: TraceFacetOptions,
  omittedFacet?: TraceFacetKey,
): ChSql | undefined {
  const totalTokens = raw("(coalesce(input_tokens, 0) + coalesce(output_tokens, 0))");
  const costUsd = raw("toFloat64(coalesce(cost_usd, 0))");
  return and(
    options.since && ch`started_at >= ${options.since}`,
    options.until && ch`started_at < ${options.until}`,
    options.scope === "root" && raw("parent_span_id IS NULL"),
    options.name ? containsText(raw("name"), options.name) : undefined,
    options.model ? containsText(raw("model"), options.model) : undefined,
    omittedFacet !== "tool" && options.tool ? containsText(toolName, options.tool) : undefined,
    options.experiment ? containsText(raw("experiment_name"), options.experiment) : undefined,
    options.arm ? containsText(raw("experiment_arm"), options.arm) : undefined,
    options.errorOnly && raw("status_code = 2"),
    agentDimensionFilter(projectId, options),
    omittedFacet !== "service" &&
      Boolean(options.services?.length) &&
      ch`service_name IN ${[...(options.services ?? [])]}`,
    omittedFacet !== "name" &&
      Boolean(options.names?.length) &&
      ch`name IN ${[...(options.names ?? [])]}`,
    omittedFacet !== "status" &&
      Boolean(options.statuses?.length) &&
      ch`status_code IN ${[...(options.statuses ?? [])]}`,
    omittedFacet !== "kind" &&
      Boolean(options.kinds?.length) &&
      ch`kind IN ${[...(options.kinds ?? [])]}`,
    omittedFacet !== "environment" &&
      Boolean(options.environments?.length) &&
      ch`${environment} IN ${[...(options.environments ?? [])]}`,
    omittedFacet !== "model" &&
      Boolean(options.models?.length) &&
      ch`model IN ${[...(options.models ?? [])]}`,
    omittedFacet !== "experiment" &&
      Boolean(options.experiments?.length) &&
      ch`experiment_name IN ${[...(options.experiments ?? [])]}`,
    omittedFacet !== "arm" &&
      Boolean(options.arms?.length) &&
      ch`experiment_arm IN ${[...(options.arms ?? [])]}`,
    options.minDurationMs !== undefined && ch`duration_ms >= ${options.minDurationMs}`,
    options.maxDurationMs !== undefined && ch`duration_ms <= ${options.maxDurationMs}`,
    options.minTokens !== undefined && ch`${totalTokens} >= ${options.minTokens}`,
    options.maxTokens !== undefined && ch`${totalTokens} <= ${options.maxTokens}`,
    options.minCostUsd !== undefined && ch`${costUsd} >= ${options.minCostUsd}`,
    options.maxCostUsd !== undefined && ch`${costUsd} <= ${options.maxCostUsd}`,
  );
}

/** `runFacetFilter`: the span is in the window, and its run matches every other filter. */
function runFacetFilter(
  projectId: string,
  options: TraceFacetOptions,
  omittedFacet?: TraceFacetKey,
): ChSql | undefined {
  const memberships = runMemberships(projectId, {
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
    missingParentRuns: options.missingParentRuns,
  });
  return and(
    timeWindow(options),
    options.scope === "root" && raw("parent_span_id IS NULL"),
    agentDimensionFilter(projectId, options),
    ...memberships,
  );
}

function hasTraceFacetFilters(options: ListTracesOptions): boolean {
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

/**
 * The options of a read with a trace filter, with the traces of the commits it names
 * (`commitTracesOf` in `../trace-filters.ts`).
 */
export type WithCommitTraces = { commitTraces?: CommitTraces };

/** The trace-level filter of the list and the trace aggregates, on `trace_id` and `rep_name`. */
function traceFilter(
  projectId: string,
  options: ListTracesOptions & WithCommitTraces,
): ChSql | undefined {
  const condition = traceFilterCondition(projectId, options.traces, options.commitTraces);
  return and(
    options.rootName !== undefined && containsText(raw("rep_name"), options.rootName),
    ...traceMemberships(projectId, options),
    condition &&
      ch`trace_id IN (SELECT trace_id FROM traces FINAL WHERE project_id = ${projectId} AND ${condition})`,
  );
}

// --- the trace list --------------------------------------------------------------------------

type RootRow = {
  trace_id: string;
  rep_span_id: string;
  rep_name: string;
  rep_started_at: string;
  rep_ended_at: string;
  rep_duration_ms: number;
  rep_status_code: number;
  rep_service_name: string | null;
  rep_experiment_name: string | null;
  rep_experiment_arm: string | null;
  rep_root_failed: boolean;
  rep_top_received?: boolean;
};

type TraceRoot = Pick<
  TraceSummary,
  | "traceId"
  | "rootSpanId"
  | "rootName"
  | "startedAt"
  | "endedAt"
  | "durationMs"
  | "statusCode"
  | "serviceName"
  | "experimentName"
  | "experimentArm"
  | "rootFailed"
  | "topSpanReceived"
>;

/** The roots of one page of `listTraces` (`limit + 1` of them), in its order. */
export async function listTraceRoots(
  db: Db,
  projectId: string,
  options: ListTracesOptions & WithCommitTraces,
  limit: number,
): Promise<TraceRoot[]> {
  const sort = options.sort ?? "started";
  const direction = options.direction === "asc" ? "ASC" : "DESC";
  const before = options.direction === "asc" ? ">" : "<";
  const window = spanWindow(projectId, options);
  const metric = sort === "tokens" || sort === "cost";
  const sortColumn =
    sort === "started"
      ? raw("rep_started_at")
      : sort === "duration"
        ? raw("rep_duration_ms")
        : sort === "tokens"
          ? raw("sort_tokens")
          : raw("sort_cost");
  const cursor = options.cursor;
  const cursorValue =
    cursor && (sort === "started" ? cursor.startedAt : (cursor.sortValue ?? undefined));
  const cursorFilter = cursor
    ? cursorValue === undefined
      ? raw("0")
      : or(
          ch`${sortColumn} ${raw(before)} ${cursorValue}`,
          ch`${sortColumn} = ${cursorValue} AND trace_id ${raw(before)} ${cursor.traceId}`,
        )
    : undefined;
  const totals = metric
    ? ch`INNER JOIN (
        SELECT trace_id,
          toFloat64(sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0))) AS sort_tokens,
          toFloat64(coalesce(sum(cost_usd), 0)) AS sort_cost
        FROM spans FINAL WHERE project_id = ${projectId} AND ${all(window)}
        GROUP BY trace_id) AS totals USING (trace_id)`
    : raw("");
  const rows = await chRows<RootRow>(
    db,
    ch`SELECT trace_id, rep_span_id, rep_name, rep_started_at, rep_ended_at, rep_duration_ms,
        rep_status_code, rep_service_name, rep_experiment_name, rep_experiment_arm, rep_root_failed${options.missingParentRuns ? raw(", rep_top_received") : raw("")}
      FROM (${representatives(projectId, options)}) AS reps ${totals}
      WHERE ${all(traceFilter(projectId, options), cursorFilter)}
      ORDER BY ${sortColumn} ${raw(direction)}, trace_id ${raw(direction)}
      LIMIT ${raw(String(limit + 1))}`,
  );
  return rows.map((row) => ({
    traceId: row.trace_id,
    rootSpanId: row.rep_span_id,
    rootName: row.rep_name,
    startedAt: fromChDateTime(row.rep_started_at),
    endedAt: fromChDateTime(row.rep_ended_at),
    durationMs: row.rep_duration_ms,
    statusCode: row.rep_status_code,
    serviceName: row.rep_service_name,
    experimentName: row.rep_experiment_name,
    experimentArm: row.rep_experiment_arm,
    rootFailed: row.rep_root_failed,
    ...(options.missingParentRuns ? { topSpanReceived: row.rep_top_received } : {}),
  }));
}

export type TracePageAggregate = {
  traceId: string;
  spanCount: number;
  errorCount: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  unpricedCalls: number;
  lastModelCallFailed: boolean;
  experimentName: string | null;
  experimentArm: string | null;
};

/**
 * The aggregates of a page's traces: the span and error counts of the whole trace, the tokens,
 * cost and unpriced calls of the window, and the experiment pair (a matching one first).
 */
export async function tracePageAggregates(
  db: Db,
  projectId: string,
  options: ListTracesOptions,
  traceIds: readonly string[],
): Promise<TracePageAggregate[]> {
  const inWindow = all(spanWindow(projectId, options));
  const active = and(
    options.experiment !== undefined && containsText(raw("experiment_name"), options.experiment),
    options.arm !== undefined && containsText(raw("experiment_arm"), options.arm),
  );
  const priority = active ? ch`if(${active}, 0, 1)` : raw("0");
  const rows = await chRows<{
    trace_id: string;
    span_count: number;
    error_count: number;
    in_tokens: number;
    out_tokens: number;
    cost_total: number;
    unpriced_calls: number;
    last_failed: boolean;
    pair_name: string | null;
    pair_arm: string | null;
  }>(
    db,
    ch`SELECT trace_id, count() AS span_count, countIf(status_code = 2) AS error_count,
        toFloat64(coalesce(sumIf(input_tokens, ${inWindow}), 0)) AS in_tokens,
        toFloat64(coalesce(sumIf(output_tokens, ${inWindow}), 0)) AS out_tokens,
        toFloat64(coalesce(sumIf(cost_usd, ${inWindow}), 0)) AS cost_total,
        countIf(cost_usd IS NULL AND model IS NOT NULL
          AND (input_tokens IS NOT NULL OR output_tokens IS NOT NULL) AND ${inWindow}) AS unpriced_calls,
        ${lastModelCallFailed()} AS last_failed,
        argMinIf(tuple(experiment_name, experiment_arm),
          tuple(${priority}, parent_span_id IS NOT NULL, started_at, span_id),
          experiment_name IS NOT NULL OR experiment_arm IS NOT NULL) AS pair,
        tupleElement(pair, 1) AS pair_name, tupleElement(pair, 2) AS pair_arm
      FROM spans FINAL
      WHERE project_id = ${projectId} AND trace_id IN ${[...traceIds]}
      GROUP BY trace_id`,
  );
  return rows.map((row) => ({
    traceId: row.trace_id,
    spanCount: row.span_count,
    errorCount: row.error_count,
    inputTokens: row.in_tokens,
    outputTokens: row.out_tokens,
    costUsd: row.cost_total,
    unpricedCalls: row.unpriced_calls,
    lastModelCallFailed: row.last_failed,
    experimentName: row.pair_name,
    experimentArm: row.pair_arm,
  }));
}

// --- spans, facets, aggregates ----------------------------------------------------------------

type SpanRow = {
  id: string;
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  name: string;
  kind: number;
  span_class: string;
  started_at: string;
  duration_ms: number;
  status_code: number;
  service_name: string | null;
  operation_name: string | null;
  model: string | null;
  tool_name: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_value: number | null;
  experiment_name: string | null;
};

/** The rows of one `listSpans` page (`limit + 1`), in its order. */
export async function listSpanRows(
  db: Db,
  projectId: string,
  options: ListSpansOptions,
  limit: number,
) {
  const sort = options.sort ?? "started";
  const direction = options.direction === "asc" ? "ASC" : "DESC";
  const before = raw(options.direction === "asc" ? ">" : "<");
  const sortColumn =
    sort === "started"
      ? raw("started_at")
      : sort === "duration"
        ? raw("duration_ms")
        : sort === "tokens"
          ? raw("(coalesce(input_tokens, 0) + coalesce(output_tokens, 0))")
          : raw("toFloat64(coalesce(cost_usd, 0))");
  const cursor = options.cursor;
  const cursorValue =
    cursor && (sort === "started" ? cursor.startedAt : (cursor.sortValue ?? undefined));
  const cursorFilter = cursor
    ? cursorValue === undefined
      ? raw("0")
      : or(
          ch`${sortColumn} ${before} ${cursorValue}`,
          ch`${sortColumn} = ${cursorValue} AND id ${before} ${cursor.id}`,
        )
    : undefined;
  const rows = await chRows<SpanRow>(
    db,
    ch`SELECT id, trace_id, span_id, parent_span_id, name, kind, span_class, started_at,
        duration_ms, status_code, service_name, operation_name, model, ${toolName} AS tool_name,
        input_tokens, output_tokens, toFloat64(cost_usd) AS cost_value, experiment_name
      FROM spans FINAL
      WHERE project_id = ${projectId} AND ${all(namedSpans(options.spanKeys), spanFacetFilter(projectId, options), cursorFilter)}
      ORDER BY ${sortColumn} ${raw(direction)}, id ${raw(direction)}
      LIMIT ${raw(String(limit + 1))}`,
  );
  return rows.map((row) => {
    const inputTokens = row.input_tokens ?? 0;
    const outputTokens = row.output_tokens ?? 0;
    return {
      id: row.id,
      traceId: row.trace_id,
      spanId: row.span_id,
      parentSpanId: row.parent_span_id,
      name: row.name,
      kind: row.kind,
      spanClass: row.span_class,
      startedAt: fromChDateTime(row.started_at),
      durationMs: row.duration_ms,
      statusCode: row.status_code,
      serviceName: row.service_name,
      operationName: row.operation_name,
      model: row.model,
      toolName: row.tool_name,
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
      costUsd: row.cost_value ?? 0,
      unpriced: isUnpricedCall({
        costUsd: row.cost_value,
        model: row.model,
        inputTokens: row.input_tokens,
        outputTokens: row.output_tokens,
      }),
      experimentName: row.experiment_name,
    };
  });
}

/** The span expression of each facet. */
const FACET_EXPRESSIONS: Readonly<Record<TraceFacetKey, ChSql>> = {
  service: raw("service_name"),
  name: raw("name"),
  status: raw("toString(status_code)"),
  kind: raw("toString(kind)"),
  environment,
  model: raw("model"),
  tool: toolName,
  experiment: raw("experiment_name"),
  arm: raw("experiment_arm"),
};

/**
 * A value of only the whitespace JavaScript's `trim()` strips: a blank facet value, dropped
 * before ranking as the Postgres read drops it.
 */
const BLANK = `^[${[
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005,
  0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
]
  .map((code) => `\\x{${code.toString(16)}}`)
  .join("")}]*$`;

/** The top values of these facets, each counted under the filter (`countFacetValues`). */
export async function countFacetValues(
  db: Db,
  projectId: string,
  options: TraceFacetOptions,
  facets: readonly TraceFacetKey[],
  valueLimit: number,
  omittedFacet?: TraceFacetKey,
): Promise<{ facet: TraceFacetKey; value: string; count: number }[]> {
  const pairs = join(
    facets.map((facet) => ch`tuple(${facet}, toNullable(toString(${FACET_EXPRESSIONS[facet]})))`),
    ", ",
  );
  const count = options.unifiedRunStatus ? raw("uniqExact(trace_id)") : raw("count()");
  const filter = options.unifiedRunStatus
    ? runFacetFilter(projectId, options, omittedFacet)
    : spanFacetFilter(projectId, options, omittedFacet);
  return chRows(
    db,
    ch`SELECT facet, value, count FROM (
        SELECT tupleElement(fv, 1) AS facet, tupleElement(fv, 2) AS value, ${count} AS count
        FROM spans FINAL
        ARRAY JOIN [${pairs}] AS fv
        WHERE project_id = ${projectId} AND ${all(filter)}
        GROUP BY facet, value)
      WHERE value IS NOT NULL AND NOT match(value, ${BLANK})
      ORDER BY facet ASC, count DESC, value ASC
      LIMIT ${raw(String(valueLimit))} BY facet`,
  );
}

type VolumeRow = { day: string; hour?: number; count: number; error_count: number };

function toVolume(rows: VolumeRow[]): TraceAggregateVolume[] {
  return rows.map((row) => ({
    day: row.day,
    ...(row.hour === undefined ? {} : { hour: row.hour }),
    count: row.count,
    errorCount: row.error_count,
  }));
}

/** `getSpanAggregates` on ClickHouse. */
export async function getSpanAggregates(
  db: Db,
  projectId: string,
  options: TraceFacetOptions & TraceVolumeOptions,
): Promise<TraceAggregateSummary> {
  const where = ch`project_id = ${projectId} AND ${all(spanFacetFilter(projectId, options))}`;
  const hourly = options.volumeBucket === "hour";
  const [totals, volume] = await Promise.all([
    chRows<{
      count: number;
      error_count: number;
      p50: number | null;
      p95: number | null;
      p99: number | null;
      cost: number;
      tokens: number;
    }>(
      db,
      ch`SELECT count() AS count, countIf(status_code = 2) AS error_count,
          ${percentile(0.5, raw("duration_ms"))} AS p50, ${percentile(0.95, raw("duration_ms"))} AS p95,
          ${percentile(0.99, raw("duration_ms"))} AS p99,
          toFloat64(coalesce(sum(cost_usd), 0)) AS cost,
          toFloat64(sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0))) AS tokens
        FROM spans FINAL WHERE ${where}`,
    ),
    chRows<VolumeRow>(
      db,
      ch`SELECT formatDateTime(started_at, '%F', 'UTC') AS day,
          ${hourly ? raw("toHour(started_at, 'UTC') AS hour,") : raw("")}
          count() AS count, countIf(status_code = 2) AS error_count
        FROM spans FINAL WHERE ${where}
        GROUP BY day${hourly ? raw(", hour") : raw("")} ORDER BY day${hourly ? raw(", hour") : raw("")}`,
    ),
  ]);
  const row = totals[0];
  const count = row?.count ?? 0;
  const errorCount = row?.error_count ?? 0;
  return {
    count,
    errorCount,
    errorRate: count === 0 ? 0 : errorCount / count,
    p50DurationMs: row?.p50 ?? null,
    p95DurationMs: row?.p95 ?? null,
    p99DurationMs: row?.p99 ?? null,
    costUsd: row?.cost ?? 0,
    totalTokens: row?.tokens ?? 0,
    volume: toVolume(volume),
  };
}

/** `percentile_cont`: linear between the two nearest values, NULL with no rows. */
function percentile(level: number, expression: ChSql): ChSql {
  return ch`if(count() = 0, NULL, quantileExactInclusive(${raw(String(level))})(${expression}))`;
}

/**
 * `traceRollups`: one row per trace of the window, its representative's name, start and duration,
 * and the totals of all its spans. `has_error` follows the run rule asked for.
 */
function traceRollups(
  projectId: string,
  window: Window & RunRuleOptions,
  traceCondition?: ChSql,
): ChSql {
  const failed = window.unifiedRunStatus
    ? raw("(rep_root_failed OR last_failed)")
    : raw("rep_status_code = 2");
  return ch`SELECT trace_id, rep_name, rep_started_at, rep_duration_ms,
      toUInt8(${failed}) AS has_error, toUInt8(any_failed) AS has_failed_span,
      t_input, t_output, t_cost
    FROM (
      SELECT * FROM (${representatives(projectId, window)})
      WHERE ${all(traceCondition)}
    ) AS reps
    INNER JOIN (
      SELECT trace_id, countIf(status_code = 2) > 0 AS any_failed, ${lastModelCallFailed()} AS last_failed,
        toFloat64(coalesce(sum(input_tokens), 0)) AS t_input,
        toFloat64(coalesce(sum(output_tokens), 0)) AS t_output,
        toFloat64(coalesce(sum(cost_usd), 0)) AS t_cost
      FROM spans FINAL
      WHERE project_id = ${projectId} AND trace_id IN (
        SELECT trace_id FROM (${representatives(projectId, window)}) WHERE ${all(traceCondition)})
      GROUP BY trace_id
    ) AS totals USING (trace_id)`;
}

/** `getTraceAggregates` on ClickHouse. */
export async function getTraceAggregates(
  db: Db,
  projectId: string,
  options: ListTracesOptions & TraceWindow & TraceVolumeOptions & RunRuleOptions & WithCommitTraces,
): Promise<TraceAggregateSummary> {
  const rollups = traceRollups(projectId, options, traceFilter(projectId, options));
  const hourly = options.volumeBucket === "hour";
  const [totals, volume] = await Promise.all([
    chRows<{
      count: number;
      error_count: number;
      p50: number | null;
      p95: number | null;
      p99: number | null;
      cost: number;
      tokens: number;
      failed_spans: number;
    }>(
      db,
      ch`SELECT count() AS count, sum(has_error) AS error_count,
          ${percentile(0.5, raw("rep_duration_ms"))} AS p50,
          ${percentile(0.95, raw("rep_duration_ms"))} AS p95,
          ${percentile(0.99, raw("rep_duration_ms"))} AS p99,
          sum(t_cost) AS cost, sum(t_input + t_output) AS tokens,
          sum(has_failed_span) AS failed_spans
        FROM (${rollups})`,
    ),
    chRows<VolumeRow>(
      db,
      ch`SELECT formatDateTime(rep_started_at, '%F', 'UTC') AS day,
          ${hourly ? raw("toHour(rep_started_at, 'UTC') AS hour,") : raw("")}
          count() AS count, sum(has_error) AS error_count
        FROM (${rollups})
        GROUP BY day${hourly ? raw(", hour") : raw("")} ORDER BY day${hourly ? raw(", hour") : raw("")}`,
    ),
  ]);
  const row = totals[0];
  const count = row?.count ?? 0;
  const errorCount = row?.error_count ?? 0;
  return {
    count,
    errorCount,
    errorRate: count === 0 ? 0 : errorCount / count,
    p50DurationMs: row?.p50 ?? null,
    p95DurationMs: row?.p95 ?? null,
    p99DurationMs: row?.p99 ?? null,
    costUsd: row?.cost ?? 0,
    totalTokens: row?.tokens ?? 0,
    volume: toVolume(volume),
    ...(options.unifiedRunStatus ? { failedSpanCount: row?.failed_spans ?? 0 } : {}),
  };
}

/** `listOperations` on ClickHouse. */
export async function listOperations(
  db: Db,
  projectId: string,
  options: ListOperationsOptions,
  rowLimit: number,
): Promise<OperationAggregate[]> {
  const groupBy = options.groupBy ?? "name";
  const runKey = isAgentDimension(groupBy) ? runAttributeOf(groupBy) : undefined;
  const key = isAgentDimension(groupBy)
    ? agentDimensionExpression(groupBy)
    : groupBy === "model"
      ? raw("model")
      : groupBy === "tool"
        ? rolledUpToolName()
        : raw("name");
  const source = runKey
    ? ch`(SELECT * FROM spans FINAL WHERE project_id = ${projectId}) AS s
        LEFT JOIN (${runRoots(projectId, runKey)}) AS run USING (trace_id)`
    : raw("spans FINAL");
  const duration = durationWithoutHumanWait();
  const sorts: Record<NonNullable<ListOperationsOptions["sort"]>, string> = {
    key: "key",
    count: "count",
    errorRate: "error_rate",
    p50: "p50",
    p95: "p95",
    p99: "p99",
    cost: "cost",
    tokens: "tokens",
  };
  const direction = options.direction === "asc" ? "ASC" : "DESC";
  const rows = await chRows<{
    key: string;
    count: number;
    error_count: number;
    error_rate: number;
    p50: number;
    p95: number;
    p99: number;
    cost: number;
    tokens: number;
  }>(
    db,
    ch`SELECT ${key} AS key, count() AS count, countIf(status_code = 2) AS error_count,
        countIf(status_code = 2) / count() AS error_rate,
        quantileExactInclusive(0.5)(${duration}) AS p50,
        quantileExactInclusive(0.95)(${duration}) AS p95,
        quantileExactInclusive(0.99)(${duration}) AS p99,
        toFloat64(coalesce(sum(cost_usd), 0)) AS cost,
        toFloat64(sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0))) AS tokens
      FROM ${source}
      WHERE project_id = ${projectId} AND ${all(
        spanFacetFilter(projectId, options),
        groupBy !== "name" && ch`${key} IS NOT NULL AND trimBoth(${key}) != ''`,
      )}
      GROUP BY key
      ORDER BY ${raw(sorts[options.sort ?? "count"])} ${raw(direction)}, key ASC
      LIMIT ${raw(String(rowLimit))}`,
  );
  return rows.map((row) => ({
    key: row.key,
    count: row.count,
    errorCount: row.error_count,
    errorRate: row.error_rate,
    p50DurationMs: row.p50,
    p95DurationMs: row.p95,
    p99DurationMs: row.p99,
    costUsd: row.cost,
    totalTokens: row.tokens,
  }));
}

/** `countToolCalls` on ClickHouse. */
export async function countToolCalls(
  db: Db,
  projectId: string,
  since: Date,
  until?: Date,
): Promise<Map<string, number>> {
  const tool = rolledUpToolName();
  const rows = await chRows<{ tool: string; calls: number }>(
    db,
    ch`SELECT ${tool} AS tool, count() AS calls FROM spans FINAL
      WHERE project_id = ${projectId} AND started_at >= ${since}
        AND ${all(until && ch`started_at < ${until}`)}
        AND tool IS NOT NULL AND trimBoth(tool) != ''
      GROUP BY tool`,
  );
  return new Map(rows.map((row) => [row.tool, row.calls]));
}

// --- one trace --------------------------------------------------------------------------------

export type FullSpanRow = Omit<
  OtelSpan,
  | "receivedAt"
  | "startedAt"
  | "endedAt"
  | "attributes"
  | "experimentAttrs"
  | "events"
  | "links"
  | "properties"
> & {
  receivedAt: string;
  startedAt: string;
  endedAt: string;
  attributesJson: string;
  experimentAttrs: string | null;
  events: string | null;
  links: string | null;
  properties: Record<string, string>;
};

/** The columns of a whole `spans` row, named as `OtelSpan` names them; {@link toOtelSpan} reads them. */
export const FULL_SPAN_COLUMNS =
  raw(`id, project_id AS projectId, received_at AS receivedAt, trace_id AS traceId,
        span_id AS spanId, event_id AS eventId, source_id AS sourceId,
        parent_span_id AS parentSpanId, name, kind, span_class AS spanClass,
        started_at AS startedAt, ended_at AS endedAt, duration_ms AS durationMs,
        status_code AS statusCode, service_name AS serviceName, scope_name AS scopeName,
        operation_name AS operationName, provider_name AS providerName, model,
        input_tokens AS inputTokens, output_tokens AS outputTokens,
        cached_tokens AS cachedTokens, reasoning_tokens AS reasoningTokens,
        if(cost_usd IS NULL, NULL, toDecimalString(cost_usd, 6)) AS costUsd, ttft_ms AS ttftMs,
        search_origin AS searchOrigin, search_target AS searchTarget,
        search_query AS searchQuery, search_top_k AS searchTopK,
        search_hit_count AS searchHitCount, experiment_name AS experimentName,
        experiment_arm AS experimentArm, experiment_role AS experimentRole,
        experiment_attrs AS experimentAttrs, attributes_json AS attributesJson,
        attrs_truncated AS attrsTruncated, agent_key AS agentKey, agent_source AS agentSource,
        caller_agent_key AS callerAgentKey, mcp_server AS mcpServer,
        mcp_server_source AS mcpServerSource, mcp_role AS mcpRole,
        mcp_session_id AS mcpSessionId, mcp_client AS mcpClient, session_id AS sessionId,
        session_key_rank AS sessionKeyRank, end_user_id AS endUserId,
        events, links, properties`);

/** A whole `spans` row as Postgres's `otel_spans` row. */
export function toOtelSpan({ attributesJson, ...row }: FullSpanRow): OtelSpan {
  return {
    ...row,
    receivedAt: fromChDateTime(row.receivedAt),
    startedAt: fromChDateTime(row.startedAt),
    endedAt: fromChDateTime(row.endedAt),
    attributes: JSON.parse(attributesJson) as Record<string, unknown>,
    experimentAttrs: (row.experimentAttrs ? JSON.parse(row.experimentAttrs) : {}) as Record<
      string,
      unknown
    >,
    events: row.events ? JSON.parse(row.events) : null,
    links: row.links ? JSON.parse(row.links) : null,
    // A Map has no NULL: an empty one is a span with no property values.
    properties: Object.keys(row.properties).length > 0 ? row.properties : null,
  };
}

/** One trace's spans in display order, at most `limit` of them; none when ClickHouse has none. */
export async function getTraceSpans(
  db: Db,
  projectId: string,
  traceId: string,
  limit: number,
): Promise<OtelSpan[]> {
  const rows = await chRows<FullSpanRow>(
    db,
    ch`SELECT ${FULL_SPAN_COLUMNS}
      FROM spans FINAL
      WHERE project_id = ${projectId} AND trace_id = ${traceId}
      ORDER BY started_at ASC, span_id ASC
      LIMIT ${raw(String(limit))}`,
  );
  return rows.map(toOtelSpan);
}

/** `listTraceLifecycleEvents` on ClickHouse. */
export async function listTraceLifecycleEvents(
  db: Db,
  projectId: string,
  traceId: string,
  eventNames: readonly string[],
): Promise<TraceLifecycleEvent[]> {
  const rows = await chRows<
    Omit<TraceLifecycleEvent, "occurredAt" | "experimentAttrs"> & {
      occurredAt: string;
      experimentAttrs: string | null;
    }
  >(
    db,
    ch`SELECT id, event_name AS eventName, occurred_at AS occurredAt, span_id AS spanId,
        experiment_name AS experimentName, experiment_arm AS experimentArm,
        experiment_role AS experimentRole, experiment_selection_id AS experimentSelectionId,
        experiment_attrs AS experimentAttrs
      FROM logs FINAL
      WHERE project_id = ${projectId} AND trace_id = ${traceId} AND event_name IN ${[...eventNames]}
      ORDER BY occurred_at ASC, id ASC`,
  );
  return rows.map((row) => ({
    ...row,
    occurredAt: fromChDateTime(row.occurredAt),
    experimentAttrs: (row.experimentAttrs ? JSON.parse(row.experimentAttrs) : {}) as Record<
      string,
      unknown
    >,
  }));
}

// --- KPIs ---------------------------------------------------------------------------------------

type KpiRow = {
  traceCount: number;
  errorTraceCount: number;
  averageLatencyMs: number | null;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
};

function toKpis(row: KpiRow | undefined): TraceKpis {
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
    costUsd: row?.costUsd ?? 0,
  };
}

type DailyRow = Omit<TraceDailyAggregate, "totalTokens">;

function toDaily(row: DailyRow): TraceDailyAggregate {
  return { ...row, totalTokens: row.inputTokens + row.outputTokens };
}

/** `getTraceKpis` on ClickHouse. */
export async function getTraceKpis(
  db: Db,
  projectId: string,
  window: TraceWindow & RunRuleOptions,
): Promise<TraceKpis> {
  const [row] = await chRows<KpiRow>(
    db,
    ch`SELECT count() AS traceCount, sum(has_error) AS errorTraceCount,
        if(count() = 0, NULL, avg(rep_duration_ms)) AS averageLatencyMs,
        ${percentile(0.5, raw("rep_duration_ms"))} AS p50LatencyMs,
        ${percentile(0.95, raw("rep_duration_ms"))} AS p95LatencyMs,
        sum(t_input) AS inputTokens, sum(t_output) AS outputTokens,
        sum(t_cost) AS costUsd
      FROM (${traceRollups(projectId, window)})`,
  );
  return toKpis(row);
}

/** `getTraceDailyAggregates` on ClickHouse. */
export async function getTraceDailyAggregates(
  db: Db,
  projectId: string,
  window: TraceWindow,
): Promise<TraceDailyAggregate[]> {
  const rows = await chRows<DailyRow>(
    db,
    ch`SELECT formatDateTime(rep_started_at, '%F', 'UTC') AS day, count() AS traceCount,
        sum(has_error) AS errorTraceCount, avg(rep_duration_ms) AS averageLatencyMs,
        sum(t_input) AS inputTokens, sum(t_output) AS outputTokens,
        sum(t_cost) AS costUsd
      FROM (${traceRollups(projectId, window)})
      GROUP BY day ORDER BY day`,
  );
  return rows.map(toDaily);
}

/** A summary row is an error by its root span; a row from before `root_error`, by any span. */
const SUMMARY_IS_ERROR = raw("coalesce(root_error, has_error)");

function summaryWindow(projectId: string, window: TraceWindow): ChSql {
  return ch`project_id = ${projectId} AND started_at >= ${window.since} AND started_at < ${window.until}`;
}

/** `getTraceKpisFromSummaries` on ClickHouse: the `traces` table. */
export async function getTraceKpisFromSummaries(
  db: Db,
  projectId: string,
  window: TraceWindow,
): Promise<TraceKpis> {
  const [row] = await chRows<KpiRow>(
    db,
    ch`SELECT count() AS traceCount, countIf(${SUMMARY_IS_ERROR}) AS errorTraceCount,
        if(count() = 0, NULL, avg(duration_ms)) AS averageLatencyMs,
        ${percentile(0.5, raw("duration_ms"))} AS p50LatencyMs,
        ${percentile(0.95, raw("duration_ms"))} AS p95LatencyMs,
        toFloat64(sum(input_tokens)) AS inputTokens, toFloat64(sum(output_tokens)) AS outputTokens,
        toFloat64(sum(cost_usd)) AS costUsd
      FROM traces FINAL WHERE ${summaryWindow(projectId, window)}`,
  );
  return toKpis(row);
}

/** `getTraceDailyAggregatesFromSummaries` on ClickHouse. */
export async function getTraceDailyAggregatesFromSummaries(
  db: Db,
  projectId: string,
  window: TraceWindow,
): Promise<TraceDailyAggregate[]> {
  const rows = await chRows<DailyRow>(
    db,
    ch`SELECT formatDateTime(started_at, '%F', 'UTC') AS day, count() AS traceCount,
        countIf(${SUMMARY_IS_ERROR}) AS errorTraceCount, avg(duration_ms) AS averageLatencyMs,
        toFloat64(sum(input_tokens)) AS inputTokens, toFloat64(sum(output_tokens)) AS outputTokens,
        toFloat64(sum(cost_usd)) AS costUsd
      FROM traces FINAL WHERE ${summaryWindow(projectId, window)}
      GROUP BY day ORDER BY day`,
  );
  return rows.map(toDaily);
}

/** The start of the project's newest span, or null when it has none. */
export async function latestSpanAt(db: Db, projectId: string): Promise<Date | null> {
  const [row] = await chRows<{ latest: string | null }>(
    db,
    ch`SELECT if(count() = 0, NULL, max(started_at)) AS latest FROM spans FINAL
      WHERE project_id = ${projectId}`,
  );
  return row?.latest ? fromChDateTime(row.latest) : null;
}
