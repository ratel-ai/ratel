import { and, asc, eq, isNull, or } from "drizzle-orm";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import { ch, chRows, fromChDateTime, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import {
  MAX_SESSION_RUNS,
  type RunSpanRow,
  type SessionRuns,
  sessionRuns,
} from "@/lib/views/session-chat/runs-model";

/**
 * The read behind a conversation's runs (RTL-410, `runs-model.ts`): its root
 * spans and tool spans from `otel_spans`, by the conversation id ingest stored
 * (`otel_spans_project_session_started_idx`), or by trace id when the session
 * is a trace standing in for one (a tool server without a session). Bounded.
 * Only the content-free columns and attributes ingest kept are read.
 */

export type RunsDb = Pick<ReturnType<typeof getDb>, "select">;

/** Spans read at most for one session. */
export const MAX_SESSION_RUN_SPANS = 5_000;

export async function loadSessionRuns(
  projectId: string,
  sessionId: string,
  db: RunsDb = getDb(),
  maxSpans: number = MAX_SESSION_RUN_SPANS,
): Promise<SessionRuns> {
  const client = await telemetryReadClient();
  if (client) {
    const rows = await chRows<
      Omit<RunSpanRow, "attributes" | "startedAt" | "endedAt"> & {
        attributes_json: string;
        started: string;
        ended: string;
      }
    >(
      client,
      ch`SELECT trace_id AS traceId, span_id AS spanId, parent_span_id AS parentSpanId, name,
          operation_name AS operation, toString(started_at) AS started,
          toString(ended_at) AS ended, duration_ms AS durationMs, status_code AS statusCode,
          attributes_json, agent_key AS agentKey
        FROM spans FINAL
        WHERE project_id = ${projectId}
          AND (session_id = ${sessionId} OR trace_id = ${sessionId})
          AND (parent_span_id IS NULL OR operation_name = 'execute_tool')
        ORDER BY started_at, span_id
        LIMIT ${raw(String(Math.trunc(maxSpans)))}`,
    );
    return sessionRuns(
      rows.map(({ attributes_json, started, ended, ...row }) => ({
        ...row,
        attributes: JSON.parse(attributes_json) as RunSpanRow["attributes"],
        startedAt: fromChDateTime(started).toISOString(),
        endedAt: fromChDateTime(ended).toISOString(),
      })),
      { maxRuns: MAX_SESSION_RUNS },
    );
  }
  const rows = await db
    .select({
      traceId: otelSpans.traceId,
      spanId: otelSpans.spanId,
      parentSpanId: otelSpans.parentSpanId,
      name: otelSpans.name,
      operation: otelSpans.operationName,
      startedAt: otelSpans.startedAt,
      endedAt: otelSpans.endedAt,
      durationMs: otelSpans.durationMs,
      statusCode: otelSpans.statusCode,
      attributes: otelSpans.attributes,
      agentKey: otelSpans.agentKey,
    })
    .from(otelSpans)
    .where(
      and(
        eq(otelSpans.projectId, projectId),
        or(eq(otelSpans.sessionId, sessionId), eq(otelSpans.traceId, sessionId)),
        or(isNull(otelSpans.parentSpanId), eq(otelSpans.operationName, "execute_tool")),
      ),
    )
    .orderBy(asc(otelSpans.startedAt), asc(otelSpans.spanId))
    .limit(maxSpans);
  const spans: RunSpanRow[] = rows.map((row) => ({
    ...row,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt.toISOString(),
  }));
  return sessionRuns(spans, { maxRuns: MAX_SESSION_RUNS });
}
