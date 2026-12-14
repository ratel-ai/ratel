import type { ClickHouseClient } from "@clickhouse/client";
import { and, eq, inArray, isNotNull, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { firstSessionOfTraces } from "@/lib/ingest/otlp/clickhouse-reads";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import { eventWriteStamp, lockTraceEventWrites } from "@/lib/ingest/trace-events/clickhouse-only";
import { traceEvents } from "@/lib/ingest/trace-events/schema";
import { AGENT_RUN_EVENT_TYPE } from "@/lib/ingest/trace-events/turns-schedule";
import {
  chTimeOf,
  onlyReadClient,
  storedClickHouseRows,
  withOnlyRetries,
  writeVersion,
} from "@/lib/platform/clickhouse/only";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { writeClickHouseRows } from "@/lib/platform/clickhouse/write";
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
  // ClickHouse is the only store of the events and the spans (`telemetry.clickhouse.only`).
  const onlyClient = await onlyReadClient();
  if (onlyClient) return settleInClickHouse(onlyClient, db, projectId, traceIds, mapped);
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
  const first = sql`transports as (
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
  // clickhouse-only: with the setting on, `settleInClickHouse` writes the ClickHouse rows instead.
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

/** A run's own session key rank and whether its span named a session, from its payload. */
function runPayload(payload: string): {
  named: boolean;
  ownRank: number;
  hasSession: string | null;
} {
  const parsed = JSON.parse(payload) as Record<string, unknown>;
  const text = (value: unknown) =>
    value === undefined || value === null
      ? null
      : typeof value === "string"
        ? value
        : JSON.stringify(value);
  const hasSession = text(parsed.has_session);
  const rank = text(parsed.session_key_rank);
  return {
    named: hasSession === "true",
    ownRank: rank === null ? NO_RANK : Number.parseInt(rank, 10),
    hasSession,
  };
}

/**
 * `settleRunSessions` with ClickHouse as the only store of the events: the same choice, made on the
 * stored rows, and each run whose session changes written again as a new version, with a new
 * receipt time. A failed read or write throws, so the batch is tried again.
 */
async function settleInClickHouse(
  client: ClickHouseClient,
  db: Pick<ReturnType<typeof getDb>, "execute">,
  projectId: string,
  traceIds: readonly string[],
  mapped: boolean,
): Promise<number> {
  const runs = await withOnlyRetries("trace_events", projectId, traceIds.length, (read) =>
    chRows<{ id: string; traceId: string | null; sessionId: string | null; payload: string }>(
      read,
      ch`SELECT id, trace_id AS traceId, session_id AS sessionId, payload FROM trace_events FINAL
        WHERE project_id = ${projectId} AND trace_id IN ${[...new Set(traceIds)]}
          AND type = ${AGENT_RUN_EVENT_TYPE}`,
    ),
  );
  const unsettled = runs.filter((run) => {
    const { ownRank, hasSession } = runPayload(run.payload);
    return mapped ? ownRank > 0 : hasSession === "false";
  });
  if (unsettled.length === 0) return 0;
  const runTraces = [...new Set(unsettled.flatMap((run) => run.traceId ?? []))];
  const first = new Map(
    (await firstSessionOfTraces(client, projectId, runTraces)).map((row) => [row.traceId, row]),
  );
  const changed = unsettled.filter((run) => {
    const session = run.traceId ? first.get(run.traceId) : undefined;
    if (!session) return false;
    const { named, ownRank } = runPayload(run.payload);
    return (!named || Number(session.rank) < ownRank) && run.sessionId !== session.sessionId;
  });
  if (changed.length === 0) return 0;
  const stored = await withOnlyRetries("trace_events", projectId, changed.length, (read) =>
    storedClickHouseRows(
      read,
      "trace_events",
      "id",
      projectId,
      changed.map((run) => run.id),
    ),
  );
  // As a consolidation: under the lock the turn build waits for, received at the Postgres clock.
  const write = async (tx: Pick<ReturnType<typeof getDb>, "execute">) => {
    await lockTraceEventWrites(tx);
    const rows = settledRows(changed, stored, first, chTimeOf(await eventWriteStamp(tx)));
    await writeClickHouseRows(null, { table: "trace_events", keyExpr: "id" }, projectId, rows, {
      now: true,
    });
    return rows.length;
  };
  const transaction = (db as Partial<Pick<ReturnType<typeof getDb>, "transaction">>).transaction;
  return transaction ? ((await transaction.call(db, (tx) => write(tx))) as number) : write(db);
}

/** The settled runs' rows: the stored row with the new session, received again at `receivedAt`. */
function settledRows(
  changed: readonly { id: string; traceId: string | null }[],
  stored: ReadonlyMap<string, Record<string, unknown>>,
  first: ReadonlyMap<string, { sessionId: string }>,
  receivedAt: string,
) {
  const version = writeVersion();
  return changed.flatMap((run) => {
    const row = stored.get(run.id);
    const session = run.traceId ? first.get(run.traceId) : undefined;
    if (!row || !session) return [];
    return [
      {
        ...row,
        session_id: session.sessionId,
        received_at: receivedAt,
        // The event time is the receipt time of an event with none of its own.
        event_time: row.occurred_at ?? receivedAt,
        version,
        is_deleted: 0,
        _key: run.id,
      },
    ];
  });
}
