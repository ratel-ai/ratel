import type { ClickHouseClient } from "@clickhouse/client";
import { sql } from "drizzle-orm";
import type { TraceReanalysisPort, TraceReanalysisResult } from "@/lib/contracts/trace-reanalysis";
import type { CloudEvent } from "@/lib/ingest/cloud-schema";
import {
  type AnalysisCall,
  deriveAnalysisRows,
  type SpanSession,
  settleAnalyzedSessions,
  storeAnalysisRows,
} from "@/lib/ingest/otlp/analysis-rows";
import {
  MCP_SESSION_KEYS,
  resolveUp,
  SESSION_KEYS,
  USER_KEYS,
} from "@/lib/ingest/otlp/attr-resolve";
import { RATEL } from "@/lib/ingest/otlp/constants";
import type { SpanDimensions } from "@/lib/ingest/otlp/dimensions";
import type { PersistSpansDeps } from "@/lib/ingest/otlp/ingest-spans";
import { settleRunSessions } from "@/lib/ingest/otlp/run-sessions";
import type { FindRuntimeInvokes } from "@/lib/ingest/otlp/runtime-duplicates";
import { findRuntimeInvokes } from "@/lib/ingest/otlp/runtime-facts-query";
import type { StoredSpanEvent } from "@/lib/ingest/otlp/span-events";
import type { AttrMap, DecodedSpan } from "@/lib/ingest/otlp/types";
import { piiIngest } from "@/lib/ingest/pii/ingest";
import type { ParsedTraceEvent } from "@/lib/ingest/trace-events/parse";
import { insertTraceEvents } from "@/lib/ingest/trace-events/queries";
import type { TraceTurnsIngestDeps } from "@/lib/ingest/trace-events/turns-schedule";
import { scheduleProjectDrain } from "@/lib/jobs/route-helpers";
import { clickHouseOnly, onlyReadClient } from "@/lib/platform/clickhouse/only";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { getDb } from "@/lib/platform/db/client";
import { getLogger, type LogError } from "@/lib/platform/logger";
import { reportServerException } from "@/lib/platform/telemetry";
import { enqueueBuildTraceTurnsJob } from "./queries";

/**
 * The analysis of traces that ingest stored and did not analyze (`ingested_only`), done later
 * from what is stored: the spans in `otel_spans` and the model calls in `events`. It runs the
 * analysis steps of ingest (`ingest/otlp/analysis-rows.ts`) on them, so a reanalyzed trace gets
 * the ledger rows that ingest gives an analyzed trace, and the turn build is queued.
 *
 * - Idempotent: every row id is deterministic, so a second run adds no row and queues no build.
 * - `received_at` of a new row is the time of the write, so the turn build, which reads by
 *   `received_at` cursor, reads it. The rows keep the times of the trace (`occurred_at`).
 * - It does not decide whether a trace may be analyzed: the edition marks it analyzed first, or
 *   the analysis filter keeps its rows hidden.
 * - The rows need no write of their own to ClickHouse: `insertTraceEvents` writes the tool calls.
 *
 * What a stored span does not keep, and ingest had (`span-rows.ts`): its content attributes and
 * events, attributes over the stored bound, and its resource attributes other than `service.name`.
 * Each span takes the session, the end user and the dimensions that ingest stored for it, not
 * new ones. A trace whose spans came in several exports is derived as one export.
 */

type Db = ReturnType<typeof getDb>;

export interface TraceReanalysisDeps {
  db: Db;
  /** Queues the turn build. Absent, none is queued. */
  traceTurns?: TraceTurnsIngestDeps;
  /** PII Redaction: a project can have turned it on after its spans were stored. */
  redaction?: PersistSpansDeps["redaction"];
  findRuntimeInvokes?: FindRuntimeInvokes;
  logError: LogError;
  captureFailure: (error: unknown) => void;
}

/** Where a model call's captured input is, and where the stored call's user messages go back. */
const INPUT_MESSAGES = "gen_ai.input.messages";

/** Traces read and written at a time. */
export const TRACES_PER_PART = 200;

/** The lane of the reanalysis, for failure reports. */
export const TRACE_REANALYSIS_ENDPOINT = "trace_reanalysis";

/** The core's reanalysis, lent to the edition at startup (`instrumentation-node.ts`). */
export function createTraceReanalysis(
  deps: (projectId: string) => TraceReanalysisDeps = defaultDeps,
): TraceReanalysisPort {
  return {
    reanalyzeTraces: (projectId, traceIds) =>
      reanalyzeStoredTraces(projectId, traceIds, deps(projectId)),
  };
}

/**
 * Derives and stores the analysis rows of these traces of one project from their stored spans. It
 * reads and writes {@link TRACES_PER_PART} traces at a time, so any number of ids fits the bind
 * limit of a query and the memory of one part.
 */
export async function reanalyzeStoredTraces(
  projectId: string,
  traceIds: readonly string[],
  deps: TraceReanalysisDeps,
): Promise<TraceReanalysisResult> {
  const ids = [...new Set(traceIds)];
  const result: TraceReanalysisResult = { traces: 0, spans: 0, rows: 0 };
  for (let start = 0; start < ids.length; start += TRACES_PER_PART) {
    const part = await reanalyzePart(projectId, ids.slice(start, start + TRACES_PER_PART), deps);
    result.traces += part.traces;
    result.spans += part.spans;
    result.rows += part.rows;
  }
  return result;
}

async function reanalyzePart(
  projectId: string,
  ids: readonly string[],
  deps: TraceReanalysisDeps,
): Promise<TraceReanalysisResult> {
  const stored = await storedSpans(deps.db, projectId, ids);
  if (stored.length === 0) return { traces: 0, spans: 0, rows: 0 };
  const calls = await storedCalls(deps.db, projectId, ids, stored);

  const analysisDeps = {
    insertTraceEvents: (id: string, rows: ParsedTraceEvent[]) =>
      insertTraceEvents(id, rows, deps.db),
    settleRunSessions: (id: string, request: Parameters<typeof settleRunSessions>[1]) =>
      settleRunSessions(id, request, deps.db),
    traceTurns: deps.traceTurns,
    findRuntimeInvokes: deps.findRuntimeInvokes,
    logError: deps.logError,
    captureFailure: deps.captureFailure,
  };
  const context = {
    projectId,
    organization: null,
    endpoint: TRACE_REANALYSIS_ENDPOINT,
    foldIntentGraph: false,
    redelivers: false,
  };
  const redacts = (await deps.redaction?.enabled(projectId)) ?? false;

  const derived: ParsedTraceEvent[] = [];
  const traces = groupByTrace(stored);
  for (const [traceId, rows] of traces) {
    const traceCalls = calls.filter((call) => call.traceId === traceId);
    const spans = rows.map(toDecodedSpan);
    putStoredContent(spans, rows, traceCalls);
    if (redacts) await deps.redaction?.spans(projectId, spans);
    const sessionKeys = putStoredIds(spans, rows);
    derived.push(
      ...(await deriveAnalysisRows(
        {
          projectId,
          spans,
          calls: traceCalls,
          dimensions: new Map(rows.map((row) => [row.span_id, dimensionsOf(row)])),
          receivedAt: new Date(
            rows.reduce((first, row) => Math.min(first, row.received_ms), Number.POSITIVE_INFINITY),
          ),
          sessionKeys,
        },
        analysisDeps,
      )),
    );
  }

  const written = await storeAnalysisRows(derived, context, analysisDeps);
  const spanSessions: SpanSession[] = stored.map((row) => ({
    traceId: row.trace_id,
    sessionId: row.session_id,
  }));
  const settled = await settleAnalyzedSessions(
    stored.map(toDecodedSpan),
    derived,
    spanSessions,
    { ...context, mapped: stored.some((row) => row.session_key_rank !== null) },
    analysisDeps,
  );
  if (!settled) throw new Error("trace reanalysis: run sessions not settled");
  return { traces: traces.size, spans: stored.length, rows: written };
}

const logger = getLogger("ledger/trace-reanalysis");

function defaultDeps(projectId: string): TraceReanalysisDeps {
  return {
    db: getDb(),
    traceTurns: {
      enqueueBuild: (id) => enqueueBuildTraceTurnsJob(id),
      scheduleProjectDrain: (id) => scheduleProjectDrain(id),
    },
    redaction: piiIngest,
    findRuntimeInvokes: (id, probe) => findRuntimeInvokes(id, probe),
    logError: (message, error, fields) => logger.error({ ...fields, err: error }, message),
    captureFailure: (error) =>
      reportServerException(error, `project:${projectId}`, {
        endpoint: TRACE_REANALYSIS_ENDPOINT,
        operation: "trace_reanalysis",
      }),
  };
}

/** A stored span as the reanalysis reads it. */
interface StoredSpanRow {
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  name: string;
  kind: number;
  status_code: number;
  service_name: string | null;
  scope_name: string | null;
  started_ms: number;
  duration_ms: number;
  received_ms: number;
  session_id: string | null;
  session_key_rank: number | null;
  end_user_id: string | null;
  attributes: AttrMap;
  events: StoredSpanEvent[] | null;
  agent_key: string | null;
  agent_source: string | null;
  caller_agent_key: string | null;
  mcp_server: string | null;
  mcp_server_source: string | null;
  mcp_role: string | null;
  mcp_session_id: string | null;
  mcp_client: string | null;
  search_query: string | null;
}

/**
 * The stored spans of these traces. With `telemetry.clickhouse.only`, `otel_spans` holds no row,
 * so they are read from ClickHouse's `spans`.
 */
async function storedSpans(
  db: Pick<Db, "execute">,
  projectId: string,
  traceIds: readonly string[],
): Promise<StoredSpanRow[]> {
  const client = await onlyReadClient();
  if (client) return storedSpansCh(client, projectId, traceIds);
  return rowsOf<StoredSpanRow>(
    await db.execute(sql`
      select trace_id, span_id, parent_span_id, name, kind, status_code, service_name, scope_name,
        ${epochMs("started_at")} as started_ms, duration_ms, ${epochMs("received_at")} as received_ms,
        session_id, session_key_rank, end_user_id, attributes, events,
        agent_key, agent_source, caller_agent_key, mcp_server, mcp_server_source, mcp_role,
        mcp_session_id, mcp_client, search_query
      from otel_spans
      where project_id = ${projectId}::uuid and trace_id in ${textList(traceIds)}
      order by started_at, trace_id, span_id`),
  ).map((row) => ({
    ...row,
    started_ms: Number(row.started_ms),
    duration_ms: Number(row.duration_ms),
    received_ms: Number(row.received_ms),
  }));
}

type ChSpanRow = Omit<
  StoredSpanRow,
  "kind" | "status_code" | "session_key_rank" | "attributes" | "events"
> & {
  kind: string | number;
  status_code: string | number;
  session_key_rank: string | number | null;
  attributes_json: string;
  events: string | null;
};

/** `storedSpans` on ClickHouse: the same columns, in the same order. */
async function storedSpansCh(
  client: ClickHouseClient,
  projectId: string,
  traceIds: readonly string[],
): Promise<StoredSpanRow[]> {
  const rows = await chRows<ChSpanRow>(
    client,
    ch`SELECT trace_id, span_id, parent_span_id, name, kind, status_code, service_name, scope_name,
        toFloat64(toUnixTimestamp64Micro(started_at)) / 1000 AS started_ms, duration_ms,
        toFloat64(toUnixTimestamp64Micro(received_at)) / 1000 AS received_ms,
        session_id, session_key_rank, end_user_id, attributes_json, events,
        agent_key, agent_source, caller_agent_key, mcp_server, mcp_server_source, mcp_role,
        mcp_session_id, mcp_client, search_query
      FROM spans FINAL
      WHERE project_id = ${projectId} AND trace_id IN ${[...traceIds]} AND is_deleted = 0
      ORDER BY started_at, trace_id, span_id`,
  );
  return rows.map(({ attributes_json, events, ...row }) => ({
    ...row,
    kind: Number(row.kind),
    status_code: Number(row.status_code),
    session_key_rank: row.session_key_rank === null ? null : Number(row.session_key_rank),
    started_ms: Number(row.started_ms),
    duration_ms: Number(row.duration_ms),
    received_ms: Number(row.received_ms),
    attributes: JSON.parse(attributes_json || "{}") as AttrMap,
    events: events ? (JSON.parse(events) as StoredSpanEvent[]) : null,
  }));
}

/** A stored model call, and the span it was made from. */
interface StoredCall extends AnalysisCall {
  spanId: string | null;
}

/**
 * The stored model calls of these traces, with the `service.name` of their span. A call stored
 * with no `occurred_at` is dated when it was received: ingest used its metric's event time.
 */
async function storedCalls(
  db: Pick<Db, "execute">,
  projectId: string,
  traceIds: readonly string[],
  spans: readonly StoredSpanRow[],
): Promise<StoredCall[]> {
  // With `telemetry.clickhouse.only` the span of a call is one of `spans`, read
  // from ClickHouse, and not the join on the empty `otel_spans`.
  const only = clickHouseOnly();
  const spanOf = new Map(spans.map((span) => [`${span.trace_id}:${span.span_id}`, span]));
  const rows = rowsOf<{
    trace_id: string | null;
    span_id: string | null;
    payload: CloudEvent | null;
    dedupe_hash: string | null;
    occurred_ms: number;
    service_name: string | null;
  }>(
    await db.execute(sql`
      select e.trace_id, e.span_id, e.payload, e.dedupe_hash,
        ${epochMs("coalesce(e.occurred_at, e.received_at)")} as occurred_ms,
        ${only ? sql`null::text` : sql`s.service_name`} as service_name
      from events e
      ${
        only
          ? sql``
          : sql`left join otel_spans s
        on s.project_id = e.project_id and s.trace_id = e.trace_id and s.span_id = e.span_id`
      }
      where e.project_id = ${projectId}::uuid and e.trace_id in ${textList(traceIds)}`),
  );
  return rows.map((row) => ({
    traceId: row.trace_id,
    spanId: row.span_id,
    payload: row.payload,
    dedupeHash: row.dedupe_hash,
    occurredAt: new Date(Number(row.occurred_ms)),
    sourceId: only
      ? (spanOf.get(`${row.trace_id}:${row.span_id}`)?.service_name ?? null)
      : row.service_name,
  }));
}

function groupByTrace(rows: readonly StoredSpanRow[]): Map<string, StoredSpanRow[]> {
  const traces = new Map<string, StoredSpanRow[]>();
  for (const row of rows) {
    const trace = traces.get(row.trace_id);
    if (trace) trace.push(row);
    else traces.set(row.trace_id, [row]);
  }
  return traces;
}

/** A stored row as the span ingest saw, as far as the row keeps it. */
function toDecodedSpan(row: StoredSpanRow): DecodedSpan {
  return {
    traceId: row.trace_id,
    spanId: row.span_id,
    parentSpanId: row.parent_span_id,
    name: row.name,
    kind: row.kind,
    startUnixMs: row.started_ms,
    endUnixMs: row.started_ms + row.duration_ms,
    attributes: { ...row.attributes },
    events: (row.events ?? []).map((event) => ({
      name: event.name,
      timeUnixMs: event.timeUnixMs,
      attributes: { ...(event.attributes as AttrMap) },
    })),
    statusCode: row.status_code,
    resourceAttributes: row.service_name ? { "service.name": row.service_name } : {},
    scopeName: row.scope_name,
  };
}

/**
 * Puts back the content that a stored span lost and another column kept: the query of a
 * `ratel.search` span (`search_query`), and the user messages of a model call (its `events` row),
 * which give the call its ask. Only where the span has none.
 */
function putStoredContent(
  spans: DecodedSpan[],
  rows: readonly StoredSpanRow[],
  calls: readonly StoredCall[],
): void {
  const bySpan = new Map(spans.map((span) => [span.spanId, span]));
  spans.forEach((span, index) => {
    const query = rows[index]?.search_query ?? null;
    if (query !== null && span.attributes[RATEL.searchQuery] === undefined)
      span.attributes[RATEL.searchQuery] = query;
  });
  for (const call of calls) {
    const span = call.spanId ? bySpan.get(call.spanId) : undefined;
    const asks = call.payload?.messages.filter((message) => message.role === "user") ?? [];
    if (!span || asks.length === 0 || span.attributes[INPUT_MESSAGES] !== undefined) continue;
    span.attributes[INPUT_MESSAGES] = JSON.stringify(asks);
  }
}

/**
 * Puts the session and the end user that ingest stored for each span on the span itself, under
 * the keys that are read first. A session that a key of the project's own mapping gave keeps its
 * place in the mapping: returns the session keys to read them with. The stored answer counts, not
 * today's mapping: a mapping applies to the traces that arrive after it (ADR-0026).
 */
function putStoredIds(spans: DecodedSpan[], rows: readonly StoredSpanRow[]): readonly string[] {
  const maxRank = rows.reduce((max, row) => Math.max(max, row.session_key_rank ?? -1), -1);
  const keys = Array.from({ length: maxRank + 1 }, (_, i) => `reanalysis.session.${i}`);
  // Decided before any span changes: a key put on an ancestor is read up by its children.
  const byId = new Map(spans.map((span) => [span.spanId, span]));
  const sessionKeyOf = spans.map((span, index) => {
    const row = rows[index];
    if (!row || row.session_id === null) return undefined;
    if (row.session_key_rank !== null) return keys[row.session_key_rank];
    return standardSessionKey(span, byId, row.session_id);
  });
  spans.forEach((span, index) => {
    const row = rows[index];
    if (!row) return;
    if (row.end_user_id !== null) span.attributes[USER_KEYS[0]] = row.end_user_id;
    const key = sessionKeyOf[index];
    if (row.session_id !== null && key) span.attributes[key] = row.session_id;
  });
  return keys;
}

/**
 * The standard key that gave the span its session: an MCP transport session (`mcp.session.id`)
 * stays one, since a model call does not take it as its session (`derive-model-calls.ts`).
 */
function standardSessionKey(
  span: DecodedSpan,
  byId: ReadonlyMap<string, DecodedSpan>,
  sessionId: string,
): string {
  if (resolveUp(span, byId, SESSION_KEYS)) return SESSION_KEYS[0];
  return resolveUp(span, byId, MCP_SESSION_KEYS) === sessionId
    ? MCP_SESSION_KEYS[0]
    : SESSION_KEYS[0];
}

/** The dimensions that ingest stored for the span. */
function dimensionsOf(row: StoredSpanRow): SpanDimensions {
  return {
    agentKey: row.agent_key,
    agentSource: row.agent_source as SpanDimensions["agentSource"],
    callerAgentKey: row.caller_agent_key,
    mcpServer: row.mcp_server,
    mcpServerSource: row.mcp_server_source as SpanDimensions["mcpServerSource"],
    mcpRole: row.mcp_role as SpanDimensions["mcpRole"],
    mcpSessionId: row.mcp_session_id,
    mcpClient: row.mcp_client,
  };
}

function epochMs(column: string) {
  return sql.raw(`(extract(epoch from ${column}) * 1000)::float8`);
}

function textList(values: readonly string[]) {
  return sql`(${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )})`;
}

function rowsOf<T>(result: unknown): T[] {
  return ((result as { rows?: T[] }).rows ?? (result as T[])) as T[];
}
