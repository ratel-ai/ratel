import type { ClickHouseClient } from "@clickhouse/client";
import {
  type ChSql,
  ch,
  chRows,
  fromChDateTime,
  param,
  raw,
} from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import type { StepSpan } from "@/lib/readings/trace-signals/run-steps/fold";

/**
 * The spans the run-steps reading folds (ADR-0020): one window of a project's spans in
 * ClickHouse, newest first up to {@link MAX_STEP_SPANS}. Only the columns
 * a step's name needs are read, and of `attributes` only the three keys `step-kind.ts` reads.
 *
 * The table is sorted by project and day, not by time, so one query for the newest spans holds the
 * wide columns of far more spans than it returns. Two queries avoid that: a light one finds the time
 * where the newest spans start, and the full one reads from there.
 */

/** Spans one reading reads at most; a busier window reads its newest. */
export const MAX_STEP_SPANS = 50_000;

/**
 * The limits of each query. A larger read fails alone, not the server; few threads keep it small,
 * because each thread holds its own rows of the wide columns.
 */
const STEP_SPANS_SETTINGS = {
  max_memory_usage: String(2 * 1024 ** 3),
  max_threads: 2,
} as const;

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

/** The window's newest `limit` spans, newest first. */
export async function readNewestStepSpans(
  client: ClickHouseClient,
  projectId: string,
  window: { start: Date; end: Date },
  limit: number,
): Promise<FlowSpansPage> {
  const kept = Math.trunc(limit);
  const inWindow = ch`project_id = ${projectId} AND started_at >= ${window.start}
              AND started_at < ${window.end}`;
  // The first span past the limit: with one, the window has more spans than are read.
  const [cutoff] = await chRows<{ started: string }>(
    client,
    ch`SELECT toString(started_at) AS started
            FROM spans FINAL
            WHERE ${inWindow}
            ORDER BY started_at DESC
            LIMIT 1 OFFSET ${raw(String(kept))}`,
    STEP_SPANS_SETTINGS,
  );
  // As ClickHouse wrote it: a Date would drop its microseconds.
  const from = cutoff
    ? ch`project_id = ${projectId} AND started_at >= ${param(cutoff.started, "DateTime64(6, 'UTC')")}
              AND started_at < ${window.end}`
    : inWindow;
  const rows = await readStepSpans(client, from, kept);

  const spans = rows.map(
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
  return { spans, truncated: cutoff !== undefined };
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

/** The newest `limit` spans that match `where`, with the columns of a step. */
function readStepSpans(
  client: ClickHouseClient,
  where: ChSql,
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
            WHERE ${where}
            ORDER BY started_at DESC
            LIMIT ${raw(String(limit))}`,
    STEP_SPANS_SETTINGS,
  );
}
