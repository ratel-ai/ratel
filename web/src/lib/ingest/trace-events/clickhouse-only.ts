import type { ClickHouseClient } from "@clickhouse/client";
import { type SQL, sql } from "drizzle-orm";
import {
  type BuildableHit,
  type BuildableTraceEvent,
  buildToolCallRow,
  buildTraceEventHitRows,
  buildTraceEventRow,
  isToolCall,
} from "@/lib/ingest/trace-events/clickhouse-write";
import {
  type BuiltRow,
  type OnlyTable,
  withOnlyRetries,
  writeVersion,
} from "@/lib/platform/clickhouse/only";
import { deleteClickHouseRows, writeClickHouseRows } from "@/lib/platform/clickhouse/write";

/**
 * The consolidation of trace events with ClickHouse as their only store (`telemetry.clickhouse.only`,
 * RTL-2269): what `consolidate.ts` does with Postgres statements, on the rows ClickHouse holds.
 * - A stored id is the `ON CONFLICT DO NOTHING` of Postgres: the event is not stored again, its
 *   hits are not written and it is not counted. An SDK event rewrites a stored event of another
 *   source (`runtimeParentUpdate`), unless the batch only adds rows.
 * - The OTLP events that an SDK event replaces are deleted, with their hits and tool call.
 * - The reads come first ({@link planTraceEventsInClickHouse}); the writes come last, inside the
 *   Postgres transaction of the batch ({@link ClickHousePlan.write}): a failed write throws, the
 *   counters and sources of the batch roll back, and the queue tries the batch again. Hits and tool
 *   calls are written before their events, so a batch that failed half way writes them again.
 */

const EVENTS = { table: "trace_events", keyExpr: "id" } as const;
const HITS = { table: "trace_event_hits", keyExpr: "trace_event_id" } as const;
const TOOL_CALLS = { table: "tool_calls", keyExpr: "id" } as const;

/** An event to store, with its hits. */
export type CandidateEvent = { row: BuildableTraceEvent; hits: readonly BuildableHit[] };

export type ClickHousePlan = {
  /** The ids the batch stores (new and rewritten), as Postgres's `returning`. */
  stored: Set<string>;
  /**
   * Writes the deletes, the hits, the tool calls and the events, received at `receivedAt` (a Date,
   * or a time text of `eventWriteStamp`). Throws when a write fails.
   */
  write(receivedAt?: Date | string): Promise<void>;
};

type ExecuteDb = { execute: (query: SQL) => Promise<unknown> };

/**
 * The turn build reads events up to the start of the oldest open transaction that writes
 * `trace_events` (`turnEventsHorizon` in `ledger/turns/queries.ts`), found by its lock. With the
 * events in ClickHouse alone, a transaction that writes them takes the same lock first, so the
 * build waits for it as for a Postgres write. Call it inside the transaction.
 */
export async function lockTraceEventWrites(tx: ExecuteDb): Promise<void> {
  await tx.execute(sql`lock table trace_events in row exclusive mode`);
}

/**
 * The receipt time of events written now, from the Postgres clock (`clock_timestamp()`), as
 * ClickHouse time text with its microseconds: later than the start of the transaction, as the
 * build's horizon needs, whatever the clock of this host.
 */
export async function eventWriteStamp(tx: ExecuteDb): Promise<string> {
  const result = (await tx.execute(
    sql`select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') as at`,
  )) as { rows: { at: string }[] };
  const at = result.rows[0]?.at;
  if (!at) throw new Error("the Postgres clock gave no time");
  return at;
}

/** Runs a read of the setting, tried three times; then it throws and fails the batch. */
function read<T>(
  table: OnlyTable,
  projectId: string,
  rows: number,
  work: (client: ClickHouseClient) => Promise<T>,
): Promise<T> {
  return withOnlyRetries(table, projectId, rows, work);
}

async function rowsOf<T>(
  client: ClickHouseClient,
  query: string,
  params: Record<string, unknown>,
): Promise<T[]> {
  const result = await client.query({ query, query_params: params, format: "JSONEachRow" });
  return (await result.json()) as T[];
}

/**
 * The `event_id`s of these that ClickHouse holds as an SDK event of the project: the read of
 * `withoutSupersededOtlpEvents`.
 */
export async function storedRuntimeEventIds(
  projectId: string,
  eventIds: readonly string[],
): Promise<Set<string>> {
  if (eventIds.length === 0) return new Set();
  const rows = await read("trace_events", projectId, eventIds.length, (client) =>
    rowsOf<{ event_id: string }>(
      client,
      `SELECT DISTINCT event_id FROM trace_events FINAL
        WHERE project_id = {projectId:String} AND ingest_source = 'runtime'
          AND event_id IN {eventIds:Array(String)} AND is_deleted = 0`,
      { projectId, eventIds: [...new Set(eventIds)] },
    ),
  );
  return new Set(rows.map((row) => row.event_id));
}

type StoredHit = {
  trace_event_id: string;
  rank: number | string;
  id: string;
  end_user_id: string | null;
  target_type: string;
  target_id: string;
  score: number | null;
};

/**
 * Reads what ClickHouse holds for these events and decides what the batch stores. `supersede` are
 * the `event_id`s of the batch's SDK events: the OTLP events with one of them are deleted (none when
 * `appendOnly`).
 */
export async function planTraceEventsInClickHouse(
  projectId: string,
  candidates: readonly CandidateEvent[],
  { appendOnly, supersede }: { appendOnly: boolean; supersede: readonly string[] },
): Promise<ClickHousePlan> {
  const ids = candidates.map(({ row }) => row.id);
  const replaced =
    appendOnly || supersede.length === 0
      ? []
      : await read("trace_events", projectId, supersede.length, (client) =>
          rowsOf<{ id: string }>(
            client,
            `SELECT DISTINCT id FROM trace_events FINAL
              WHERE project_id = {projectId:String} AND ingest_source = 'otlp'
                AND event_id IN {eventIds:Array(String)} AND is_deleted = 0`,
            { projectId, eventIds: [...new Set(supersede)] },
          ),
        );
  const deleted = new Set(replaced.map((row) => row.id));
  const storedSource = new Map(
    (
      await read("trace_events", projectId, ids.length, (client) =>
        rowsOf<{ id: string; ingest_source: string | null }>(
          client,
          `SELECT id, ingest_source FROM trace_events FINAL
            WHERE project_id = {projectId:String} AND id IN {ids:Array(String)} AND is_deleted = 0`,
          { projectId, ids },
        ),
      )
    )
      .filter((row) => !deleted.has(row.id))
      .map((row) => [row.id, row.ingest_source]),
  );

  const fresh: CandidateEvent[] = [];
  const rewritten: CandidateEvent[] = [];
  for (const candidate of candidates) {
    if (!storedSource.has(candidate.row.id)) fresh.push(candidate);
    else if (
      !appendOnly &&
      candidate.row.ingestSource === "runtime" &&
      storedSource.get(candidate.row.id) !== "runtime"
    )
      rewritten.push(candidate);
  }

  // A rewritten event keeps its stored hits (Postgres's hits are `on conflict do nothing`); they
  // take the event's new time and source, as the read-back joins them to it.
  const rewrittenIds = rewritten.map(({ row }) => row.id);
  const storedHits =
    rewrittenIds.length === 0
      ? []
      : await read("trace_event_hits", projectId, rewrittenIds.length, (client) =>
          rowsOf<StoredHit>(
            client,
            `SELECT trace_event_id, rank, id, end_user_id, target_type, target_id, score
              FROM trace_event_hits FINAL
              WHERE project_id = {projectId:String} AND trace_event_id IN {ids:Array(String)}
                AND is_deleted = 0`,
            { projectId, ids: rewrittenIds },
          ),
        );

  // The receipt time is the write's (`write`), as Postgres's `now()` of a new or rewritten row.
  const toStore = [...fresh, ...rewritten].map(({ row, hits }) => ({
    row: { ...row, receivedAt: undefined },
    hits,
  }));
  return {
    stored: new Set(toStore.map(({ row }) => row.id)),
    write: async (receivedAt: Date | string = new Date()) => {
      if (toStore.length === 0 && deleted.size === 0) return;
      const deleteVersion = writeVersion();
      const gone = [...deleted];
      // A rewritten event that is no tool call now has none (Postgres's view drops it).
      const noToolCall = rewritten.filter(({ row }) => !isToolCall(row)).map(({ row }) => row.id);
      await remove(EVENTS, projectId, gone, deleteVersion);
      await remove(HITS, projectId, gone, deleteVersion);
      await remove(TOOL_CALLS, projectId, [...gone, ...noToolCall], deleteVersion);

      const version = writeVersion();
      const hits: BuiltRow[] = [];
      const toolCalls: BuiltRow[] = [];
      const events: BuiltRow[] = [];
      for (const { row, hits: sent } of toStore) {
        const kept = storedHits.filter((hit) => hit.trace_event_id === row.id);
        const keptRanks = new Set(kept.map((hit) => Number(hit.rank)));
        hits.push(
          ...kept.map((hit) => ({
            ...buildTraceEventHitRows(
              row,
              [
                {
                  rank: Number(hit.rank),
                  targetType: hit.target_type,
                  targetId: hit.target_id,
                  score: hit.score,
                  id: hit.id,
                },
              ],
              version,
              receivedAt,
            )[0],
            end_user_id: hit.end_user_id,
            _key: row.id,
          })),
          ...buildTraceEventHitRows(
            row,
            sent.filter((hit) => !keptRanks.has(hit.rank)),
            version,
            receivedAt,
          ),
        );
        const toolCall = buildToolCallRow(row, version, receivedAt);
        if (toolCall) toolCalls.push(toolCall);
        events.push(buildTraceEventRow(row, version, receivedAt));
      }
      await writeClickHouseRows(null, HITS, projectId, hits, { now: true });
      await writeClickHouseRows(null, TOOL_CALLS, projectId, toolCalls, { now: true });
      await writeClickHouseRows(null, EVENTS, projectId, events, { now: true });
    },
  };
}

async function remove(
  writer: { table: OnlyTable; keyExpr: string },
  projectId: string,
  keys: readonly string[],
  version: number,
): Promise<void> {
  if (keys.length === 0) return;
  await withOnlyRetries(writer.table, projectId, keys.length, (client) =>
    deleteClickHouseRows(client, writer.table, projectId, writer.keyExpr, keys, version),
  );
}
