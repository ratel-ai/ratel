import { ch, chRows, fromChDateTime, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import type { StepSpan } from "@/lib/readings/trace-signals/run-steps/fold";

/**
 * The spans the run-steps reading folds (ADR-0020): one window of a project's spans in
 * ClickHouse, newest first up to {@link MAX_STEP_SPANS}. Only the columns
 * a step's name needs are read, and of `attributes` only the three keys `step-kind.ts` reads.
 */

/** Spans one reading reads at most; a busier window reads its newest. */
export const MAX_STEP_SPANS = 50_000;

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
  const client = await telemetryReadClient();
  const rows = (
    await chRows<{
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
    }>(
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
            WHERE project_id = ${projectId} AND started_at >= ${window.start}
              AND started_at < ${window.end}
            ORDER BY started_at DESC
            LIMIT ${raw(String(Math.trunc(limit) + 1))}`,
    )
  ).map(({ started, ...row }) => ({ ...row, startedAt: fromChDateTime(started) }));

  const truncated = rows.length > limit;
  const spans = rows.slice(0, limit).map(
    ({ toolName, agentName, operation, ...row }): StepSpan => ({
      ...row,
      attributes: {
        ...(toolName ? { "gen_ai.tool.name": toolName } : {}),
        ...(agentName ? { "gen_ai.agent.name": agentName } : {}),
        ...(operation ? { "gen_ai.operation.name": operation } : {}),
      },
    }),
  );
  return { spans, truncated };
}
