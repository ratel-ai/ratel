import { GEN_AI } from "@/lib/ingest/otlp/constants";
import { ch, chRows, fromChDateTime, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import {
  MAX_SESSION_RUNS,
  type RunSpanRow,
  type SessionRuns,
  sessionRuns,
} from "@/lib/views/session-chat/runs-model";

/**
 * The read behind a conversation's runs (RTL-410, `runs-model.ts`), from ClickHouse's spans. First
 * the traces with a span in the session, by the conversation id ingest stored: often only some
 * spans of a run carry it, not its root. Then the root, run and tool spans of those traces,
 * and of the trace with that id when the session is a trace standing in for
 * one (a tool server without a session). One project's spans only. Bounded.
 * Only the content-free columns and attributes ingest kept are read.
 */

export type RunsDb = Pick<ReturnType<typeof getDb>, "select" | "selectDistinct">;

/** Spans read at most for one session. */
export const MAX_SESSION_RUN_SPANS = 5_000;

export async function loadSessionRuns(
  projectId: string,
  sessionId: string,
  _db?: RunsDb,
  maxSpans: number = MAX_SESSION_RUN_SPANS,
): Promise<SessionRuns> {
  const rows = await chRows<
    Omit<RunSpanRow, "attributes" | "startedAt" | "endedAt"> & {
      attributes_json: string;
      started: string;
      ended: string;
    }
  >(
    await telemetryReadClient(),
    ch`SELECT trace_id AS traceId, span_id AS spanId, parent_span_id AS parentSpanId, name,
        operation_name AS operation, toString(started_at) AS started,
        toString(ended_at) AS ended, duration_ms AS durationMs, status_code AS statusCode,
        attributes_json, agent_key AS agentKey
      FROM spans FINAL
      WHERE project_id = ${projectId}
        AND (trace_id = ${sessionId} OR trace_id IN (
          SELECT DISTINCT trace_id FROM spans FINAL
          WHERE project_id = ${projectId} AND session_id = ${sessionId}
          LIMIT ${raw(String(Math.trunc(maxSpans)))}))
        AND (parent_span_id IS NULL OR operation_name = 'execute_tool'
          OR JSONExtractRaw(attributes_json, ${GEN_AI.agentInvocationRoot}) = 'true')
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
