import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { GEN_AI } from "@/lib/ingest/otlp/constants";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import { getDb } from "@/lib/platform/db/client";
import {
  MAX_SESSION_RUNS,
  type RunSpanRow,
  type SessionRuns,
  sessionRuns,
} from "@/lib/views/session-chat/runs-model";

/**
 * The read behind a conversation's runs (RTL-410, `runs-model.ts`). First the
 * traces with a span in the session, by the conversation id ingest stored
 * (`otel_spans_project_session_started_idx`): often only some spans of a run
 * carry it, not its root. Then the root, run and tool spans of those traces,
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
  db: RunsDb = getDb(),
  maxSpans: number = MAX_SESSION_RUN_SPANS,
): Promise<SessionRuns> {
  const traces = await db
    .selectDistinct({ traceId: otelSpans.traceId })
    .from(otelSpans)
    .where(and(eq(otelSpans.projectId, projectId), eq(otelSpans.sessionId, sessionId)))
    .limit(maxSpans);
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
        inArray(otelSpans.traceId, [...traces.map((trace) => trace.traceId), sessionId]),
        or(
          isNull(otelSpans.parentSpanId),
          eq(otelSpans.operationName, "execute_tool"),
          sql`${otelSpans.attributes} @> ${JSON.stringify({ [GEN_AI.agentInvocationRoot]: true })}::jsonb`,
        ),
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
