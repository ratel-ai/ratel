import { and, eq, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { firstSessionOfTraces } from "@/lib/ingest/otlp/clickhouse-reads";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import { traceEvents } from "@/lib/ingest/trace-events/schema";
import { AGENT_RUN_EVENT_TYPE } from "@/lib/ingest/trace-events/turns-schedule";
import { onlyReadClient } from "@/lib/platform/clickhouse/only";
import { getDb } from "@/lib/platform/db/client";

export interface SettleRequest {
  traceIds: readonly string[];
  /**
   * The project maps its own session id keys (ADR-0026): a run that names its session with another
   * key is settled too.
   */
  mapped: boolean;
}

/** After each place a key can have in a mapping. */
const NO_RANK = 32_767;

/**
 * The session of a run whose own span names none: the first session id, in start order, on any
 * stored span of its trace, a conversation id before an MCP transport session. No such span: the
 * row keeps its trace id.
 *
 * With a mapping, a session id that a key of the project gave comes before every other one, also
 * before the id on the run's own span. Between two keys of the mapping the first one wins, and
 * between two values of one key the run's own, then the first in start order. Each stored span says
 * which key gave its id (`session_key_rank`), so the answer is the same in one export or in many.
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
  { traceIds, mapped }: SettleRequest,
  db: Pick<ReturnType<typeof getDb>, "select" | "execute"> = getDb(),
): Promise<number> {
  if (traceIds.length === 0) return 0;
  const named = sql`${traceEvents.payload} ->> 'has_session' = 'true'`;
  const ownRank = sql`coalesce((${traceEvents.payload} ->> 'session_key_rank')::int, ${NO_RANK})`;
  const unsettled = await db
    .select({ id: traceEvents.id, traceId: traceEvents.traceId })
    .from(traceEvents)
    .where(
      and(
        eq(traceEvents.projectId, projectId),
        inArray(traceEvents.traceId, [...traceIds]),
        eq(traceEvents.type, AGENT_RUN_EVENT_TYPE),
        mapped ? sql`${ownRank} > 0` : sql`${traceEvents.payload} ->> 'has_session' = 'false'`,
      ),
    );
  if (unsettled.length === 0) return 0;
  const runIds = unsettled.map((run) => run.id);
  const runTraces = [...new Set(unsettled.flatMap((run) => run.traceId ?? []))];
  const ofRuns = (column: AnyPgColumn) =>
    and(
      eq(otelSpans.projectId, projectId),
      inArray(otelSpans.traceId, runTraces),
      isNotNull(column),
    );
  // ClickHouse is the only store of spans (`telemetry.clickhouse.only`): the first session of each
  // trace comes from there, as the values of `first`.
  const client = await onlyReadClient();
  let first: SQL;
  if (client) {
    const sessions = await firstSessionOfTraces(client, projectId, runTraces);
    if (sessions.length === 0) return 0;
    first = sql`first (trace_id, session_id, rank) as (values ${sql.join(
      sessions.map((row) => sql`(${row.traceId}::text, ${row.sessionId}::text, ${row.rank}::int)`),
      sql`, `,
    )})`;
  } else {
    first = sql`transports as (
      select distinct ${otelSpans.traceId} as trace_id, ${otelSpans.mcpSessionId} as session_id
      from ${otelSpans} where ${ofRuns(otelSpans.mcpSessionId)}
    ),
    first as (
      select distinct on (${otelSpans.traceId})
        ${otelSpans.traceId} as trace_id, ${otelSpans.sessionId} as session_id,
        coalesce(${otelSpans.sessionKeyRank}, ${NO_RANK}) as rank
      from ${otelSpans}
      left join transports t
        on t.trace_id = ${otelSpans.traceId} and t.session_id = ${otelSpans.sessionId}
      where ${ofRuns(otelSpans.sessionId)}
      order by ${otelSpans.traceId}, ${otelSpans.sessionKeyRank} nulls last,
        t.session_id is not null,
        ${otelSpans.startedAt}, ${otelSpans.spanId}
    )`;
  }
  // clickhouse-only: with the setting on, Postgres holds no event to update; RTL-2270 moves this
  // to the ClickHouse rows.
  // clickhouse-write: ClickHouse holds only the tool calls of `trace_events`, and a run is none. The
  // turns that move with it write their traces' task lists (`writeTurnPage`).
  const changed = await db.execute(sql`
    with ${first}
    update ${traceEvents}
    set session_id = first.session_id, received_at = now()
    from first
    where ${inArray(traceEvents.id, runIds)} and ${traceEvents.traceId} = first.trace_id
      and (not ${named} or first.rank < ${ownRank})
      and ${traceEvents.sessionId} is distinct from first.session_id
    returning ${traceEvents.id}`);
  return ((changed as { rows?: unknown[] }).rows ?? (changed as unknown as unknown[])).length;
}
