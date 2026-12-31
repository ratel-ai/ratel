import type { OtelSpan } from "@/lib/ingest/otlp/schema";
import type { RangePreset, ResolvedRange } from "@/lib/synthesis/dashboard";
import { AGENT_DIMENSIONS } from "./agent-dimensions";
import type {
  ListOperationsOptions,
  ListSpansOptions,
  ListTracesOptions,
  OperationGroupBy,
  OperationSort,
  RecordSort,
  SortDirection,
  SpanCursor,
  SpanSummary,
  TraceCursor,
  TraceFacetFilters,
  TraceSummary,
} from "./queries";
import { isRelativeExpression, parseTimeExpression } from "./time-expression";
import {
  type SpanErrorDetail,
  spanErrorDetail,
  withoutErrorAttributes,
  withoutErrorText,
} from "./v2/error-detail";

export type TraceSearchParamValue = string | readonly string[] | undefined;

export interface TraceListSearchParams {
  [key: string]: TraceSearchParamValue;
  project?: TraceSearchParamValue;
  range?: TraceSearchParamValue;
  from?: TraceSearchParamValue;
  to?: TraceSearchParamValue;
  rootName?: TraceSearchParamValue;
  name?: TraceSearchParamValue;
  model?: TraceSearchParamValue;
  tool?: TraceSearchParamValue;
  /** The exact `gen_ai.conversation.id` whose runs the run list keeps (AOBS-3). */
  conversation?: TraceSearchParamValue;
  scope?: TraceSearchParamValue;
  groupBy?: TraceSearchParamValue;
  sort?: TraceSearchParamValue;
  direction?: TraceSearchParamValue;
  errorOnly?: TraceSearchParamValue;
  experiment?: TraceSearchParamValue;
  arm?: TraceSearchParamValue;
  exactTags?: TraceSearchParamValue;
  cursor?: TraceSearchParamValue;
  comparisons?: TraceSearchParamValue;
  comparisonMatch?: TraceSearchParamValue;
  comparisonPage?: TraceSearchParamValue;
  comparisonPageSize?: TraceSearchParamValue;
  facetService?: TraceSearchParamValue;
  facetName?: TraceSearchParamValue;
  facetStatus?: TraceSearchParamValue;
  facetKind?: TraceSearchParamValue;
  facetEnvironment?: TraceSearchParamValue;
  facetModel?: TraceSearchParamValue;
  facetExperiment?: TraceSearchParamValue;
  facetArm?: TraceSearchParamValue;
  minDurationMs?: TraceSearchParamValue;
  maxDurationMs?: TraceSearchParamValue;
  minTokens?: TraceSearchParamValue;
  maxTokens?: TraceSearchParamValue;
  minCostUsd?: TraceSearchParamValue;
  maxCostUsd?: TraceSearchParamValue;
}

export interface TraceCompareSearchParams extends TraceListSearchParams {
  a?: TraceSearchParamValue;
  b?: TraceSearchParamValue;
}

export interface TraceListFilters {
  project: string;
  range: RangePreset | "custom";
  from: string;
  to: string;
  rootName: string;
  name: string;
  model: string;
  tool: string;
  /**
   * The conversation whose runs are listed; absent when not filtered. Not part
   * of the cursor's context: a cursor is a position in the window, and the
   * list links carry the filter beside it.
   */
  conversation?: string;
  errorOnly: boolean;
  experiment: string;
  arm: string;
  exactTags: boolean;
  sort: RecordSort;
  direction: SortDirection;
  facets?: TraceFacetFilters;
}

export interface TraceListView {
  range: ResolvedRange;
  filters: TraceListFilters;
  queryOptions: ListTracesOptions;
}

export interface SpanListFilters {
  project: string;
  range: RangePreset | "custom";
  from: string;
  to: string;
  scope: "all" | "root";
  name: string;
  model: string;
  tool: string;
  experiment: string;
  arm: string;
  exactTags: boolean;
  errorOnly: boolean;
  sort: RecordSort;
  direction: SortDirection;
  facets?: TraceFacetFilters;
}

export interface SpanListView {
  range: ResolvedRange;
  filters: SpanListFilters;
  queryOptions: ListSpansOptions;
}

export interface OperationsFilters {
  project: string;
  range: RangePreset | "custom";
  from: string;
  to: string;
  name: string;
  model: string;
  tool: string;
  experiment: string;
  errorOnly: boolean;
  groupBy: OperationGroupBy;
  sort: OperationSort;
  direction: SortDirection;
  facets?: TraceFacetFilters;
}

export interface OperationsView {
  range: ResolvedRange;
  filters: OperationsFilters;
  queryOptions: ListOperationsOptions;
}

export interface SpanListHrefUpdates {
  project?: string | null;
  range?: string | null;
  from?: string | null;
  to?: string | null;
  scope?: "all" | "root" | null;
  name?: string | null;
  model?: string | null;
  tool?: string | null;
  experiment?: string | null;
  arm?: string | null;
  /** Pass `null` to drop exact-tag matching along with the tags themselves. */
  exactTags?: boolean | null;
  errorOnly?: boolean | null;
  sort?: RecordSort | null;
  direction?: SortDirection | null;
  cursor?: SpanCursor | null;
}

export interface OperationsHrefUpdates {
  groupBy?: OperationGroupBy | null;
  sort?: OperationSort | null;
  direction?: SortDirection | null;
}

export type TraceSummaryView = Omit<TraceSummary, "startedAt" | "endedAt"> & {
  startedAt: string;
  endedAt: string;
};

export type SpanSummaryView = Omit<SpanSummary, "startedAt"> & {
  startedAt: string;
};

/**
 * Client-facing span shape: serialized dates, minus the row/scope identifiers
 * (`id`, `projectId`, `traceId`) the UI never renders — on a 5,000-span
 * waterfall those repeat into real payload weight.
 */
export type TraceSpanView = Omit<
  OtelSpan,
  "startedAt" | "endedAt" | "id" | "projectId" | "traceId" | "statusMessage" | "events" | "links"
> & {
  startedAt: string;
  endedAt: string;
  /** A failed span's derived error type/message/stack trace; null on spans that did not fail. */
  errorDetail: SpanErrorDetail | null;
};

/** Window every telemetry surface falls back to when `?range=` is absent or invalid. */
export const DEFAULT_TRACE_RANGE: RangePreset = "7d";

/** RTL-25: the rolling last 24 hours, a Traces-only preset that ends now rather than on a day. */
export const ROLLING_DAY_RANGE = "24h";
/** A Traces window's quick preset: a day-based one, or the rolling last 24 hours. */
export type TraceRangePreset = RangePreset | typeof ROLLING_DAY_RANGE;

const DAY_MS = 86_400_000;
const MAX_TRACE_RANGE_DAYS = 372;
const MAX_TRACE_DAY = "9999-12-30";
const TRACE_RANGE_LABELS: Record<RangePreset, string> = {
  "7d": "last 7 days",
  "14d": "last 14 days",
  "30d": "last 30 days",
  "3m": "last 3 months",
  "12m": "last 12 months",
};
const TRACE_ID_PATTERN = /^[0-9a-f]{32}$/i;
const SPAN_CURSOR_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPERATION_GROUPS: ReadonlySet<string> = new Set([
  "name",
  "model",
  "tool",
  ...AGENT_DIMENSIONS,
]);
const OPERATION_SORTS: ReadonlySet<string> = new Set([
  "key",
  "count",
  "errorRate",
  "p50",
  "p95",
  "p99",
  "cost",
  "tokens",
]);
const RECORD_SORTS: ReadonlySet<string> = new Set(["started", "duration", "tokens", "cost"]);

export function resolveTraceListView(
  params: TraceListSearchParams,
  now: Date = new Date(),
): TraceListView {
  const range = resolveTraceRange(params, now);
  const rootName = textParam(params.rootName);
  const name = textParam(params.name);
  const model = textParam(params.model);
  const tool = textParam(params.tool);
  const conversation = textParam(params.conversation);
  const exactTags = textParam(params.exactTags) === "1";
  const facets = resolveTraceFacetFilters(params);
  const experiment = exactTags ? exactTextParam(params.experiment) : textParam(params.experiment);
  const arm = exactTags ? exactTextParam(params.arm) : textParam(params.arm);
  const errorOnly = ["1", "true"].includes(textParam(params.errorOnly).toLowerCase());
  const { sort, direction } = resolveRecordSort(params);
  const filters: TraceListFilters = {
    project: textParam(params.project),
    range: range.preset,
    from: range.from,
    to: range.to,
    rootName,
    name,
    model,
    tool,
    ...(conversation ? { conversation } : {}),
    errorOnly,
    experiment,
    arm,
    exactTags,
    sort,
    direction,
    ...(hasTraceFacetFilters(facets) ? { facets } : {}),
  };
  const cursor = parseTraceCursor(textParam(params.cursor), filters);

  return {
    range,
    filters,
    queryOptions: {
      since: range.since,
      until: range.until,
      // Two instants (an exact range, or the rolling last 24 hours) select runs by their start.
      ...(exactInstants(params) || isRollingDay(params) || relativeInstants(params, now)
        ? { summaryWindow: true }
        : {}),
      rootName: rootName || undefined,
      ...(name ? { spanName: name } : {}),
      ...(model ? { model } : {}),
      ...(tool ? { tool } : {}),
      ...(conversation ? { conversation } : {}),
      errorOnly,
      experiment: experiment || undefined,
      arm: arm || undefined,
      sort,
      direction,
      ...(cursor ? { cursor } : {}),
      ...facets,
    },
  };
}

export function resolveSpanListView(
  params: TraceListSearchParams,
  now: Date = new Date(),
): SpanListView {
  const range = resolveTraceRange(params, now);
  const facets = resolveTraceFacetFilters(params);
  const { sort, direction } = resolveRecordSort(params);
  const exactTags = textParam(params.exactTags) === "1";
  const filters: SpanListFilters = {
    project: textParam(params.project),
    range: range.preset,
    from: range.from,
    to: range.to,
    scope: textParam(params.scope) === "root" ? "root" : "all",
    name: textParam(params.name),
    model: textParam(params.model),
    tool: textParam(params.tool),
    // Experiment and arm carry the same exact-vs-substring semantics as the
    // trace list (`?exactTags=1`), so a link built for one surface means the
    // same thing on the other. Dropping them here is what let a deep link from
    // an experiment finding filter the records while the filter bar above them
    // rendered empty — and then silently discard the arm on the next Apply.
    experiment: exactTags ? exactTextParam(params.experiment) : textParam(params.experiment),
    arm: exactTags ? exactTextParam(params.arm) : textParam(params.arm),
    exactTags,
    errorOnly: booleanParam(params.errorOnly),
    sort,
    direction,
    ...(hasTraceFacetFilters(facets) ? { facets } : {}),
  };
  const cursor = parseSpanCursor(textParam(params.cursor), filters);

  return {
    range,
    filters,
    queryOptions: {
      since: range.since,
      until: range.until,
      scope: filters.scope,
      name: filters.name || undefined,
      model: filters.model || undefined,
      tool: filters.tool || undefined,
      experiment: filters.experiment || undefined,
      arm: filters.arm || undefined,
      errorOnly: filters.errorOnly,
      sort,
      direction,
      ...(cursor ? { cursor } : {}),
      ...facets,
    },
  };
}

export function resolveOperationsView(
  params: TraceListSearchParams,
  now: Date = new Date(),
): OperationsView {
  const range = resolveTraceRange(params, now);
  const requestedGroup = textParam(params.groupBy);
  const requestedSort = textParam(params.sort);
  const facets = resolveTraceFacetFilters(params);
  const filters: OperationsFilters = {
    project: textParam(params.project),
    range: range.preset,
    from: range.from,
    to: range.to,
    name: textParam(params.name),
    model: textParam(params.model),
    tool: textParam(params.tool),
    experiment: textParam(params.experiment),
    errorOnly: booleanParam(params.errorOnly),
    groupBy: OPERATION_GROUPS.has(requestedGroup) ? (requestedGroup as OperationGroupBy) : "name",
    sort: OPERATION_SORTS.has(requestedSort) ? (requestedSort as OperationSort) : "count",
    direction: textParam(params.direction) === "asc" ? "asc" : "desc",
    ...(hasTraceFacetFilters(facets) ? { facets } : {}),
  };

  return {
    range,
    filters,
    queryOptions: {
      since: range.since,
      until: range.until,
      groupBy: filters.groupBy,
      sort: filters.sort,
      direction: filters.direction,
      name: filters.name || undefined,
      model: filters.model || undefined,
      tool: filters.tool || undefined,
      experiment: filters.experiment || undefined,
      errorOnly: filters.errorOnly,
      ...facets,
    },
  };
}

export function buildTraceTabHref(pathname: string, params: TraceListSearchParams): string {
  const search = toSearchParams(params);
  search.delete("cursor");
  return href(pathname, search);
}

export function buildSpanListHref(
  pathname: string,
  params: TraceListSearchParams,
  updates: SpanListHrefUpdates = {},
  now: Date = new Date(),
): string {
  const search = toSearchParams(params);
  const filterKeys: readonly (keyof SpanListHrefUpdates)[] = [
    "project",
    "range",
    "from",
    "to",
    "scope",
    "name",
    "model",
    "tool",
    "experiment",
    "arm",
    "exactTags",
    "errorOnly",
    "sort",
    "direction",
  ];
  if (filterKeys.some((key) => Object.hasOwn(updates, key))) {
    search.delete("cursor");
  }
  for (const key of filterKeys) {
    if (!Object.hasOwn(updates, key)) continue;
    const value = updates[key];
    if (value === true) search.set(key, "1");
    else if (typeof value === "string" && value.trim()) search.set(key, value.trim());
    else search.delete(key);
  }
  if (Object.hasOwn(updates, "range") && updates.range !== "custom") {
    if (!Object.hasOwn(updates, "from")) search.delete("from");
    if (!Object.hasOwn(updates, "to")) search.delete("to");
  }
  if (Object.hasOwn(updates, "cursor")) {
    if (updates.cursor) {
      const filters = resolveSpanListView(searchParamsRecord(search), now).filters;
      search.set("cursor", serializeSpanCursor(updates.cursor, filters));
    } else {
      search.delete("cursor");
    }
  }
  return href(pathname, search);
}

export function buildOperationsHref(
  pathname: string,
  params: TraceListSearchParams,
  updates: OperationsHrefUpdates = {},
): string {
  const search = toSearchParams(params);
  search.delete("cursor");
  for (const key of ["groupBy", "sort", "direction"] as const) {
    if (!Object.hasOwn(updates, key)) continue;
    const value = updates[key];
    if (value) search.set(key, value);
    else search.delete(key);
  }
  return href(pathname, search);
}

export function serializeSpanCursor(cursor: SpanCursor, filters: SpanListFilters): string {
  if (!SPAN_CURSOR_ID_PATTERN.test(cursor.id)) {
    throw new TypeError("Invalid span cursor");
  }
  const facets = facetCursorContext(filters.facets);
  return JSON.stringify([
    facets ? 4 : 3,
    cursor.startedAt.toISOString(),
    cursor.id,
    cursor.sortValue ?? null,
    ...spanCursorContext(filters),
    ...(facets ? [facets] : []),
  ]);
}

export function parseSpanCursor(
  token: string | undefined,
  filters: SpanListFilters,
): SpanCursor | undefined {
  if (!token) return undefined;
  try {
    const payload: unknown = JSON.parse(token);
    const version = Array.isArray(payload) ? Number(payload[0]) : 0;
    const legacy = version === 1 || version === 2;
    const hasFacets = legacy ? version === 2 : version === 4;
    const context = spanCursorContext(filters);
    if (
      !Array.isArray(payload) ||
      ![1, 2, 3, 4].includes(version) ||
      payload.length !== (legacy ? (hasFacets ? 14 : 13) : hasFacets ? 17 : 16) ||
      hasFacets !== Boolean(filters.facets) ||
      typeof payload[1] !== "string" ||
      typeof payload[2] !== "string" ||
      !SPAN_CURSOR_ID_PATTERN.test(payload[2]) ||
      (legacy && (filters.sort !== "started" || filters.direction !== "desc")) ||
      (!legacy && !validCursorSortValue(payload[3], filters.sort)) ||
      JSON.stringify(payload.slice(legacy ? 3 : 4)) !==
        JSON.stringify([
          ...(legacy ? context.slice(0, -2) : context),
          ...(filters.facets ? [facetCursorContext(filters.facets)] : []),
        ])
    ) {
      return undefined;
    }
    const startedAt = new Date(payload[1]);
    if (Number.isNaN(startedAt.getTime()) || startedAt.toISOString() !== payload[1]) {
      return undefined;
    }
    return {
      startedAt,
      id: payload[2],
      ...(!legacy && typeof payload[3] === "number" ? { sortValue: payload[3] } : {}),
    };
  } catch {
    return undefined;
  }
}

export function resolveTraceCompareIds(
  params: Pick<TraceCompareSearchParams, "a" | "b">,
): readonly [string, string] | null {
  // Ingest stores trace ids lowercase, and the span lookup filters them
  // case-sensitively, so normalize before validating: an uppercase id from an
  // externally copied link must resolve to the stored row, not 404.
  const leftTraceId = textParam(params.a).toLowerCase();
  const rightTraceId = textParam(params.b).toLowerCase();
  if (!validTraceId(leftTraceId) || !validTraceId(rightTraceId) || leftTraceId === rightTraceId) {
    return null;
  }
  return [leftTraceId, rightTraceId];
}

export function serializeTraceCursor(cursor: TraceCursor, filters: TraceListFilters): string {
  const startedAt = cursor.startedAt.toISOString();
  if (!validTraceId(cursor.traceId)) {
    throw new TypeError("Invalid trace cursor");
  }
  const facets = facetCursorContext(filters.facets);
  return JSON.stringify([
    facets ? 6 : 5,
    startedAt,
    cursor.traceId,
    cursor.sortValue ?? null,
    ...cursorContext(filters),
    ...(facets ? [facets] : []),
  ]);
}

export function parseTraceCursor(
  token: string | undefined,
  filters: TraceListFilters,
): TraceCursor | undefined {
  if (!token) return undefined;
  try {
    const payload: unknown = JSON.parse(token);
    const version = Array.isArray(payload) ? Number(payload[0]) : 0;
    const legacy = version === 1 || version === 2;
    const current = version === 5 || version === 6;
    const hasFacets = version === 2 || version === 4 || version === 6;
    const context = current ? cursorContext(filters) : previousCursorContext(filters);
    if (
      !Array.isArray(payload) ||
      ![1, 2, 3, 4, 5, 6].includes(version) ||
      payload.length !==
        (current ? (hasFacets ? 18 : 17) : legacy ? (hasFacets ? 12 : 11) : hasFacets ? 15 : 14) ||
      hasFacets !== Boolean(filters.facets) ||
      (!current && Boolean(filters.name || filters.model || filters.tool)) ||
      typeof payload[1] !== "string" ||
      typeof payload[2] !== "string" ||
      !validTraceId(payload[2]) ||
      (legacy && (filters.sort !== "started" || filters.direction !== "desc")) ||
      (!legacy && !validCursorSortValue(payload[3], filters.sort)) ||
      JSON.stringify(payload.slice(legacy ? 3 : 4)) !==
        JSON.stringify([
          ...(legacy ? context.slice(0, -2) : context),
          ...(filters.facets ? [facetCursorContext(filters.facets)] : []),
        ])
    ) {
      return undefined;
    }
    const startedAt = new Date(payload[1]);
    if (Number.isNaN(startedAt.getTime()) || startedAt.toISOString() !== payload[1]) {
      return undefined;
    }
    return {
      startedAt,
      traceId: payload[2],
      ...(!legacy && typeof payload[3] === "number" ? { sortValue: payload[3] } : {}),
    };
  } catch {
    return undefined;
  }
}

export function toTraceSummaryView(summary: TraceSummary): TraceSummaryView {
  return {
    ...summary,
    startedAt: summary.startedAt.toISOString(),
    endedAt: summary.endedAt.toISOString(),
  };
}

export function toSpanSummaryView(summary: SpanSummary): SpanSummaryView {
  return { ...summary, startedAt: summary.startedAt.toISOString() };
}

export interface SpanViewOptions {
  /** The project's content setting: off, or not given, a failed span's error text is left out. */
  readContent?: boolean;
}

export function toTraceSpanView(
  span: OtelSpan,
  { readContent = false }: SpanViewOptions = {},
): TraceSpanView {
  // Derived before the events are stripped: the client reads the inspector's error detail from
  // here, without the span's whole event list on the wire.
  const detail = spanErrorDetail(span);
  const errorDetail = readContent ? detail : withoutErrorText(detail);
  const view: TraceSpanView &
    Partial<Pick<OtelSpan, "id" | "projectId" | "traceId" | "statusMessage" | "events" | "links">> =
    {
      ...span,
      startedAt: span.startedAt.toISOString(),
      endedAt: span.endedAt.toISOString(),
      errorDetail,
      attributes: readContent ? span.attributes : withoutErrorAttributes(span.attributes),
    };
  delete view.id;
  delete view.projectId;
  delete view.traceId;
  // `errorDetail` says it, and only to a reader who may read it.
  delete view.statusMessage;
  // AOBS-7: the turn view reads events from its run metrics; each span need not carry them to the client.
  delete view.events;
  delete view.links;
  return view;
}

function textParam(value: TraceSearchParamValue): string {
  const first = Array.isArray(value) ? value[0] : value;
  return first?.trim() ?? "";
}

function booleanParam(value: TraceSearchParamValue): boolean {
  return ["1", "true"].includes(textParam(value).toLowerCase());
}

function resolveRecordSort(params: Pick<TraceListSearchParams, "sort" | "direction">): {
  sort: RecordSort;
  direction: SortDirection;
} {
  const requested = textParam(params.sort);
  return {
    sort: RECORD_SORTS.has(requested) ? (requested as RecordSort) : "started",
    direction: textParam(params.direction) === "asc" ? "asc" : "desc",
  };
}

function exactTextParam(value: TraceSearchParamValue): string {
  const first = Array.isArray(value) ? value[0] : value;
  return first ?? "";
}

function resolveTraceFacetFilters(params: TraceListSearchParams): TraceFacetFilters {
  const duration = measureRange(params.minDurationMs, params.maxDurationMs);
  const tokens = measureRange(params.minTokens, params.maxTokens);
  const cost = measureRange(params.minCostUsd, params.maxCostUsd);
  const filters: TraceFacetFilters = {
    services: stringParams(params.facetService),
    names: stringParams(params.facetName),
    statuses: integerParams(params.facetStatus),
    kinds: integerParams(params.facetKind),
    environments: stringParams(params.facetEnvironment),
    models: stringParams(params.facetModel),
    experiments: stringParams(params.facetExperiment),
    arms: stringParams(params.facetArm),
    ...(duration.min !== undefined ? { minDurationMs: duration.min } : {}),
    ...(duration.max !== undefined ? { maxDurationMs: duration.max } : {}),
    ...(tokens.min !== undefined ? { minTokens: tokens.min } : {}),
    ...(tokens.max !== undefined ? { maxTokens: tokens.max } : {}),
    ...(cost.min !== undefined ? { minCostUsd: cost.min } : {}),
    ...(cost.max !== undefined ? { maxCostUsd: cost.max } : {}),
  };

  return Object.fromEntries(
    Object.entries(filters).filter(([, value]) => !Array.isArray(value) || value.length > 0),
  ) as TraceFacetFilters;
}

function stringParams(value: TraceSearchParamValue): string[] {
  const values = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return [...new Set(values.map((item) => item.trim()).filter(Boolean))].slice(0, 50);
}

function integerParams(value: TraceSearchParamValue): number[] {
  return stringParams(value)
    .filter((item) => /^\d+$/.test(item))
    .map(Number)
    .filter((item) => Number.isSafeInteger(item));
}

function measureRange(
  minimum: TraceSearchParamValue,
  maximum: TraceSearchParamValue,
): { min?: number; max?: number } {
  const requestedMin = nonNegativeNumberParam(minimum);
  const requestedMax = nonNegativeNumberParam(maximum);
  if (requestedMin !== undefined && requestedMax !== undefined && requestedMin > requestedMax) {
    return { min: requestedMax, max: requestedMin };
  }
  return { min: requestedMin, max: requestedMax };
}

function nonNegativeNumberParam(value: TraceSearchParamValue): number | undefined {
  const text = textParam(value);
  if (!text) return undefined;
  const parsed = Number(text);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function hasTraceFacetFilters(filters: TraceFacetFilters): boolean {
  return Object.keys(filters).length > 0;
}

function facetCursorContext(facets: TraceFacetFilters | undefined): string | undefined {
  return facets ? JSON.stringify(facets) : undefined;
}

function cursorContext(filters: TraceListFilters): readonly (string | number)[] {
  return [
    filters.project,
    filters.range,
    filters.from,
    filters.to,
    filters.rootName,
    filters.name,
    filters.model,
    filters.tool,
    filters.errorOnly ? 1 : 0,
    filters.experiment,
    filters.arm,
    filters.sort,
    filters.direction,
  ];
}

function previousCursorContext(filters: TraceListFilters): readonly (string | number)[] {
  return [
    filters.project,
    filters.range,
    filters.from,
    filters.to,
    filters.rootName,
    filters.errorOnly ? 1 : 0,
    filters.experiment,
    filters.arm,
    filters.sort,
    filters.direction,
  ];
}

function spanCursorContext(filters: SpanListFilters): readonly (string | number)[] {
  return [
    filters.project,
    filters.range,
    filters.from,
    filters.to,
    filters.scope,
    filters.name,
    filters.model,
    filters.tool,
    filters.experiment,
    filters.errorOnly ? 1 : 0,
    filters.sort,
    filters.direction,
  ];
}

function validCursorSortValue(value: unknown, sort: RecordSort): boolean {
  return sort === "started" ? value === null : typeof value === "number" && Number.isFinite(value);
}

function toSearchParams(params: TraceListSearchParams): URLSearchParams {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "string") search.set(key, value);
    else if (value !== undefined) {
      for (const item of value) search.append(key, item);
    }
  }
  return search;
}

function searchParamsRecord(search: URLSearchParams): TraceListSearchParams {
  const params: TraceListSearchParams = {};
  for (const key of new Set(search.keys())) {
    const values = search.getAll(key);
    params[key] = values.length > 1 ? values : values[0];
  }
  return params;
}

function href(pathname: string, search: URLSearchParams): string {
  const query = search.toString();
  return query ? `${pathname}?${query}` : pathname;
}

function validTraceId(value: string): boolean {
  return TRACE_ID_PATTERN.test(value) && !/^0+$/.test(value);
}

/** The preset of a range between two instants; `from` and `to` are then ISO times. */
export const EXACT_RANGE = "exact";
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/** The two instants of an exact range, or null for another range or a damaged one. */
export function exactInstants({
  range,
  from,
  to,
}: TraceListSearchParams): { since: Date; until: Date } | null {
  if (range !== EXACT_RANGE || !isInstant(from) || !isInstant(to)) return null;
  const since = new Date(from);
  const until = new Date(to);
  const span = until.getTime() - since.getTime();
  return span >= 0 && span <= MAX_TRACE_RANGE_DAYS * DAY_MS ? { since, until } : null;
}

function isInstant(value: unknown): value is string {
  return typeof value === "string" && INSTANT.test(value) && !Number.isNaN(Date.parse(value));
}

/**
 * RTL-25: a relative From and To (`from=now-6h&to=now`, no `range`), as the time picker writes
 * them: both read as times against now, and at least one relative. Null for any other range.
 */
export function relativeBounds(params: TraceListSearchParams): { from: string; to: string } | null {
  if (textParam(params.range) !== "") return null;
  const from = textParam(params.from);
  const to = textParam(params.to);
  if (!isRelativeExpression(from) && !isRelativeExpression(to)) return null;
  return from && to ? { from, to } : null;
}

/**
 * The two instants of a relative range against now, or null when it is not one or cannot be
 * read: a From or To that is not a time, an end not after the start, or more than the longest
 * window.
 */
export function relativeInstants(
  params: TraceListSearchParams,
  now: Date,
): { from: string; to: string; since: Date; until: Date } | null {
  const bounds = relativeBounds(params);
  if (!bounds) return null;
  const since = parseTimeExpression(bounds.from, now);
  const until = parseTimeExpression(bounds.to, now, { roundUp: true });
  if (!since || !until) return null;
  const span = until.getTime() - since.getTime();
  return span > 0 && span <= MAX_TRACE_RANGE_DAYS * DAY_MS ? { ...bounds, since, until } : null;
}

/** The longest window, in days. */
export const MAX_TRACE_WINDOW_DAYS = MAX_TRACE_RANGE_DAYS;

/** Whether the window is the rolling last 24 hours (`range=24h`, its first value). */
export function isRollingDay(params: TraceListSearchParams): boolean {
  return textParam(params.range) === ROLLING_DAY_RANGE;
}

export function resolveTraceRange(params: TraceListSearchParams, now: Date): ResolvedRange {
  const relative = relativeBounds(params);
  if (relative) {
    // Read against now, as an exact range is read; its days are what the chart and labels know.
    const since = parseTimeExpression(relative.from, now);
    const until = parseTimeExpression(relative.to, now, { roundUp: true });
    const span = since && until ? until.getTime() - since.getTime() : -1;
    if (since && until && span > 0 && span <= MAX_TRACE_RANGE_DAYS * DAY_MS) {
      const last = new Date(until.getTime() - 1);
      const days = resolveTraceRange(
        { range: "custom", from: utcDay(since), to: utcDay(last) },
        now,
      );
      return { ...days, since, until, label: `${relative.from} to ${relative.to}` };
    }
    return resolveTraceRange({}, now);
  }
  if (isRollingDay(params)) {
    // RTL-25: the 24 hours before now, by the instant, read like an exact range (its days are only
    // what the chart and the labels know). The Traces picker names it from the URL.
    const since = new Date(now.getTime() - DAY_MS);
    const days = resolveTraceRange({ range: "custom", from: utcDay(since), to: utcDay(now) }, now);
    return { ...days, since, until: now, label: "last 24 hours" };
  }
  const exact = exactInstants(params);
  if (exact) {
    // Its days are what the charts and the labels know; the window is the instants.
    const last = new Date(Math.max(exact.since.getTime(), exact.until.getTime() - 1));
    const days = resolveTraceRange(
      { range: "custom", from: utcDay(exact.since), to: utcDay(last) },
      now,
    );
    return { ...days, ...exact };
  }
  const requestedRange = textParam(params.range);
  const requestedFrom = isoDay(textParam(params.from));
  const requestedTo = isoDay(textParam(params.to));
  const hasCustomRange =
    (requestedRange === "custom" || requestedRange === "") &&
    requestedFrom !== null &&
    requestedTo !== null;
  const today = now.toISOString().slice(0, 10);
  const preset: RangePreset | "custom" = hasCustomRange
    ? "custom"
    : isRangePreset(requestedRange)
      ? requestedRange
      : DEFAULT_TRACE_RANGE;
  let from =
    preset === "custom"
      ? requestedFrom! < requestedTo!
        ? requestedFrom!
        : requestedTo!
      : presetStart(preset, today);
  const to =
    preset === "custom" ? (requestedFrom! < requestedTo! ? requestedTo! : requestedFrom!) : today;
  const requestedDayCount =
    (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / DAY_MS + 1;
  if (requestedDayCount > MAX_TRACE_RANGE_DAYS) {
    from = addDays(to, -(MAX_TRACE_RANGE_DAYS - 1));
  }
  const days = daysBetween(from, to);

  return {
    preset,
    from,
    to,
    since: new Date(`${from}T00:00:00.000Z`),
    until: new Date(`${addDays(to, 1)}T00:00:00.000Z`),
    days,
    label: preset === "custom" ? `${shortDay(from)} – ${shortDay(to)}` : TRACE_RANGE_LABELS[preset],
  };
}

function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

function isRangePreset(value: string): value is RangePreset {
  return Object.hasOwn(TRACE_RANGE_LABELS, value);
}

function presetStart(preset: RangePreset, today: string): string {
  switch (preset) {
    case "7d":
      return addDays(today, -6);
    case "14d":
      return addDays(today, -13);
    case "30d":
      return addDays(today, -29);
    case "3m":
      return addDays(addMonths(today, -3), 1);
    case "12m":
      return addDays(addMonths(today, -12), 1);
  }
}

function isoDay(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value > MAX_TRACE_DAY) {
    return null;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

function addDays(day: string, count: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + count * DAY_MS).toISOString().slice(0, 10);
}

function addMonths(day: string, count: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  const dayOfMonth = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + count);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(dayOfMonth, lastDay));
  return date.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    days.push(day);
  }
  return days;
}

function shortDay(day: string): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  return `${date.toLocaleString("en-US", {
    month: "short",
    timeZone: "UTC",
  })} ${date.getUTCDate()}`;
}
