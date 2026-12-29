import type { ClickHouseClient } from "@clickhouse/client";
import { ch, chRows, fromChDateTime, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import type { StepSpan } from "@/lib/readings/trace-signals/run-steps/fold";

/**
 * The spans the run-steps reading folds (ADR-0020): one window of a project's spans in
 * ClickHouse, newest first up to {@link MAX_STEP_SPANS}. Only the columns
 * a step's name needs are read, and of `attributes` only the three keys `step-kind.ts` reads.
 *
 * The table is sorted by project and day, not by time, so one query for the newest spans reads the
 * whole window first. The read goes back from the window's end in slices of 1, 2, 4... days and
 * stops when it has enough spans: a busy project reads its last day only.
 */

/** Spans one reading reads at most; a busier window reads its newest. */
export const MAX_STEP_SPANS = 50_000;

/** Memory one slice may use in ClickHouse. A larger read fails alone, not the server. */
export const STEP_SPANS_MAX_MEMORY_BYTES = 2 * 1024 ** 3;

const DAY_MS = 86_400_000;

export type StepsDb = Pick<ReturnType<typeof getDb>, "select">;

export interface FlowSpansPage {
  spans: StepSpan[];
  /** The window had more spans than were read. */
  truncated: boolean;
}

export async function loadStepSpans(
  projectId: string,
  window: { start: Date; end: Date },
  /** Unused: the spans are read from ClickHouse. Callers outside the readings still pass one. */
  _db?: StepsDb,
  limit: number = MAX_STEP_SPANS,
): Promise<FlowSpansPage> {
  return readNewestStepSpans(await telemetryReadClient(), projectId, window, limit);
}

/** The window's newest `limit` spans, newest first, read in growing slices from its end. */
export async function readNewestStepSpans(
  client: ClickHouseClient,
  projectId: string,
  window: { start: Date; end: Date },
  limit: number,
): Promise<FlowSpansPage> {
  // One more than the limit, to know that the window has more.
  const wanted = Math.trunc(limit) + 1;
  let rows: StepSpanRow[] = [];
  let to = window.end;
  for (let days = 1; to > window.start && rows.length < wanted; days *= 2) {
    const from = new Date(Math.max(window.start.getTime(), to.getTime() - days * DAY_MS));
    rows = rows.concat(await readSlice(client, projectId, { from, to }, wanted - rows.length));
    to = from;
  }

  const truncated = rows.length > limit;
  const spans = rows.slice(0, limit).map(
    ({ toolName, agentName, operation, started, ...row }): StepSpan => ({
      ...row,
      startedAt: fromChDateTime(started),
      attributes: {
        ...(toolName ? { "gen_ai.tool.name": toolName } : {}),
        ...(agentName ? { "gen_ai.agent.name": agentName } : {}),
        ...(operation ? { "gen_ai.operation.name": operation } : {}),
      },
    }),
  );
  return { spans, truncated };
}

type StepSpanRow = {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  sessionId: string | null;
  name: string;
  spanClass: string;
  operationName: string | null;
  model: string | null;
  searchQuery: string | null;
  searchTarget: string | null;
  toolName: string | null;
  agentName: string | null;
  operation: string | null;
  started: string;
  durationMs: number;
  statusCode: number;
};

/** The newest `limit` spans of one slice: `from` is in it, `to` is not. */
function readSlice(
  client: ClickHouseClient,
  projectId: string,
  { from, to }: { from: Date; to: Date },
  limit: number,
): Promise<StepSpanRow[]> {
  return chRows<StepSpanRow>(
    client,
    ch`SELECT trace_id AS traceId, span_id AS spanId, parent_span_id AS parentSpanId,
              session_id AS sessionId, name, span_class AS spanClass,
              operation_name AS operationName, model, search_query AS searchQuery,
              search_target AS searchTarget,
              if(mapContains(attributes, 'gen_ai.tool.name'), attributes['gen_ai.tool.name'], NULL) AS toolName,
              if(mapContains(attributes, 'gen_ai.agent.name'), attributes['gen_ai.agent.name'], NULL) AS agentName,
              if(mapContains(attributes, 'gen_ai.operation.name'), attributes['gen_ai.operation.name'], NULL) AS operation,
              toString(started_at) AS started, duration_ms AS durationMs, status_code AS statusCode
            FROM spans FINAL
            WHERE project_id = ${projectId} AND started_at >= ${from}
              AND started_at < ${to}
            ORDER BY started_at DESC
            LIMIT ${raw(String(Math.trunc(limit)))}`,
    { max_memory_usage: String(STEP_SPANS_MAX_MEMORY_BYTES) },
  );
}
