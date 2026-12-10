import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import { traceEvents } from "@/lib/ingest/trace-events/schema";
import { AGENT_RUN_EVENT_TYPE } from "@/lib/ingest/trace-events/turns-schedule";
import { getDb } from "@/lib/platform/db/client";

/**
 * The session of a run whose own span names none: the first session id, in start order, on any
 * stored span of its trace, a conversation id before an MCP transport session. No such span: the
 * row keeps its trace id.
 *
 * Call it after the export's rows and spans are committed. A root ends last, so its children are
 * often stored in an earlier export, and sometimes in a later one. Both exports store first and
 * settle second, so the one that commits last sees the other, in either order.
 *
 * Most exports name the session on the root, or hold no run at all, and cost one read on the trace
 * index of `trace_events`. The write touches only a row whose session changes, so a resent export
 * writes nothing. A changed row gets a new `received_at`, so that the turn build, which reads by
 * receipt time, reads it again and moves its turn.
 *
 * Returns the number of runs whose session changed.
 */
export async function settleRunSessions(
  projectId: string,
  traceIds: readonly string[],
  db: Pick<ReturnType<typeof getDb>, "select" | "execute"> = getDb(),
): Promise<number> {
  if (traceIds.length === 0) return 0;
  const unnamed = await db
    .select({ id: traceEvents.id, traceId: traceEvents.traceId })
    .from(traceEvents)
    .where(
      and(
        eq(traceEvents.projectId, projectId),
        inArray(traceEvents.traceId, [...traceIds]),
        eq(traceEvents.type, AGENT_RUN_EVENT_TYPE),
        sql`${traceEvents.payload} ->> 'has_session' = 'false'`,
      ),
    );
  if (unnamed.length === 0) return 0;
  const runIds = unnamed.map((run) => run.id);
  const runTraces = [...new Set(unnamed.flatMap((run) => run.traceId ?? []))];
  const ofRuns = (column: AnyPgColumn) =>
    and(
      eq(otelSpans.projectId, projectId),
      inArray(otelSpans.traceId, runTraces),
      isNotNull(column),
    );
  // clickhouse-write: ClickHouse holds only the tool calls of `trace_events`, and a run is none. The
  // turns that move with it write their traces' task lists (`writeTurnPage`).
  const changed = await db.execute(sql`
    with transports as (
      select distinct ${otelSpans.traceId} as trace_id, ${otelSpans.mcpSessionId} as session_id
      from ${otelSpans} where ${ofRuns(otelSpans.mcpSessionId)}
    ),
    first as (
      select distinct on (${otelSpans.traceId})
        ${otelSpans.traceId} as trace_id, ${otelSpans.sessionId} as session_id
      from ${otelSpans}
      left join transports t
        on t.trace_id = ${otelSpans.traceId} and t.session_id = ${otelSpans.sessionId}
      where ${ofRuns(otelSpans.sessionId)}
      order by ${otelSpans.traceId}, t.session_id is not null,
        ${otelSpans.startedAt}, ${otelSpans.spanId}
    )
    update ${traceEvents}
    set session_id = first.session_id, received_at = now()
    from first
    where ${inArray(traceEvents.id, runIds)} and ${traceEvents.traceId} = first.trace_id
      and ${traceEvents.sessionId} is distinct from first.session_id
    returning ${traceEvents.id}`);
  return ((changed as { rows?: unknown[] }).rows ?? (changed as unknown as unknown[])).length;
}
