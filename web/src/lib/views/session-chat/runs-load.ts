import { and, asc, eq, isNull, or } from "drizzle-orm";
import { otelSpans } from "@/lib/ingest/otlp/schema";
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
