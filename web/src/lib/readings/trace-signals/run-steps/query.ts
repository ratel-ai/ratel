import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import { getDb } from "@/lib/platform/db/client";
import type { StepSpan } from "@/lib/readings/trace-signals/run-steps/fold";

/**
 * The spans the run-steps reading folds (ADR-0020): one window of a project's `otel_spans`, newest
 * first up to {@link MAX_STEP_SPANS}, on the (project, started_at, trace) index. Only the columns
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
  db: StepsDb = getDb(),
  limit: number = MAX_STEP_SPANS,
): Promise<FlowSpansPage> {
  const rows = await db
    .select({
      traceId: otelSpans.traceId,
      spanId: otelSpans.spanId,
      parentSpanId: otelSpans.parentSpanId,
      sessionId: otelSpans.sessionId,
      name: otelSpans.name,
      spanClass: otelSpans.spanClass,
      operationName: otelSpans.operationName,
      model: otelSpans.model,
      searchQuery: otelSpans.searchQuery,
      searchTarget: otelSpans.searchTarget,
      toolName: sql<string | null>`${otelSpans.attributes} ->> 'gen_ai.tool.name'`,
      agentName: sql<string | null>`${otelSpans.attributes} ->> 'gen_ai.agent.name'`,
      operation: sql<string | null>`${otelSpans.attributes} ->> 'gen_ai.operation.name'`,
      startedAt: otelSpans.startedAt,
      durationMs: otelSpans.durationMs,
      statusCode: otelSpans.statusCode,
    })
    .from(otelSpans)
    .where(
      and(
        eq(otelSpans.projectId, projectId),
        gte(otelSpans.startedAt, window.start),
        lt(otelSpans.startedAt, window.end),
      ),
    )
    .orderBy(desc(otelSpans.startedAt))
    .limit(limit + 1);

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
