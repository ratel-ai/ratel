import { createHash } from "node:crypto";
import type { ClickHouseClient } from "@clickhouse/client";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import {
  type BuildableHit,
  type BuildableTraceEvent,
  buildToolCallRow,
  buildTraceEventHitRows,
  buildTraceEventRow,
  isToolCall,
} from "@/lib/ingest/trace-events/clickhouse-write";
import { traceEventCommits } from "@/lib/ingest/trace-events/schema";
import {
  type BuiltRow,
  type OnlyTable,
  withOnlyRetries,
  writeVersion,
} from "@/lib/platform/clickhouse/only";
import { deleteClickHouseRows, writeClickHouseRows } from "@/lib/platform/clickhouse/write";
import type { getDb } from "@/lib/platform/db/client";

/**
 * The consolidation of trace events in ClickHouse, their only store (ADR-0025, RTL-2269):
 * - A stored id is not stored again: its hits are not written and it is not counted. An SDK event
 *   rewrites a stored event of another source, unless the batch only adds rows.
 * - The OTLP events that an SDK event replaces are deleted, with their hits and tool call.
 * - The reads come first ({@link planTraceEventsInClickHouse}); the writes come last, inside the
 *   Postgres transaction of the batch ({@link ClickHousePlan.write}): a failed write throws, the
 *   counters and sources of the batch roll back, and the queue tries the batch again. Hits and tool
 *   calls are written before their events, so a batch that failed half way writes them again.
 * - Calls that do not depend on each other run at the same time ({@link together}): the two reads
 *   of the plan, the three deletes, and the hits with the tool calls. The batch holds a pooled
 *   Postgres connection for as long as it waits for ClickHouse.
 * - The transaction records its write stamp in `trace_event_commits` ({@link stampTraceEventWrite}).
 *   A stored event whose stamp has no row there was written by a transaction that did not commit
 *   (killed at the commit): the plan stores and counts it again, so the retry equals a clean run.
 */

const EVENTS = { table: "trace_events", keyExpr: "id" } as const;
const HITS = { table: "trace_event_hits", keyExpr: "trace_event_id" } as const;
const TOOL_CALLS = { table: "tool_calls", keyExpr: "id" } as const;

/** An event to store, with its hits. */
export type CandidateEvent = { row: BuildableTraceEvent; hits: readonly BuildableHit[] };

export type ClickHousePlan = {
  /** The ids the batch stores (new and rewritten), as Postgres's `returning`. */
  stored: Set<string>;
  /** Whether {@link ClickHousePlan.write} writes anything. */
  pending: boolean;
  /**
   * Writes the deletes, the hits, the tool calls and the events, received at `receivedAt` (a Date,
   * or a time text of `eventWriteStamp`). Throws when a write fails.
   */
  write(receivedAt?: Date | string): Promise<void>;
};

type ExecuteDb = { execute: (query: SQL) => Promise<unknown> };
type SelectDb = Pick<ReturnType<typeof getDb>, "select">;

/**
 * The turn build reads events up to the start of the oldest open transaction that writes trace
 * events (`turnEventsHorizon` in `ledger/turns/queries.ts`), found by its lock on
 * `trace_event_commits`. A transaction that writes events to ClickHouse takes that lock first, so
 * the build waits for it. Call it inside the transaction, before the reads of the plan.
 *
 * `keys` are the events the transaction writes (their ids and `event_id`s): it locks them until it
 * ends ({@link EVENT_LOCK_BUCKETS}). No unique key of Postgres stops two batches with the same events
 * (a Kafka worker and a lane worker, a retry beside the first try): the second waits, then reads
 * ClickHouse after the first committed, finds the events, and stores and counts nothing twice.
 * Batches with other events do not wait for each other.
 */
export async function lockTraceEventWrites(
  tx: ExecuteDb,
  projectId: string,
  keys: Iterable<string>,
): Promise<void> {
  await tx.execute(sql`lock table ${traceEventCommits} in row exclusive mode`);
  const locks = eventLockKeys(projectId, keys);
  if (locks.length === 0) return;
  // In one statement, in the order of the array: two batches never wait for each other in a circle.
  await tx.execute(
    sql`select pg_advisory_xact_lock(k) from unnest(${`{${locks.join(",")}}`}::bigint[]) as k`,
  );
}

/**
 * The events of a project are locked by bucket: at most this many locks a transaction, so a large
 * batch stays within the lock table of Postgres (`max_locks_per_transaction`). Two batches with
 * other events wait for each other only when they share a bucket.
 */
export const EVENT_LOCK_BUCKETS = 256;

/** The advisory lock keys of these events of the project, distinct and in ascending order. */
export function eventLockKeys(projectId: string, keys: Iterable<string>): string[] {
  const buckets = new Set<number>();
  for (const key of keys) buckets.add(Number(hash64(key) % BigInt(EVENT_LOCK_BUCKETS)));
  return [...buckets]
    .map((bucket) => BigInt.asIntN(64, hash64(`trace_events:${projectId}:${bucket}`)))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map(String);
}

function hash64(text: string): bigint {
  return createHash("sha256").update(text).digest().readBigUInt64BE(0);
}

/** The Postgres clock now, as ClickHouse time text with its microseconds. */
const NOW_STAMP = sql`to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US')`;

/**
 * The receipt time of events written now, from the Postgres clock (`clock_timestamp()`), as
 * ClickHouse time text with its microseconds: later than the start of the transaction, as the
 * build's horizon needs, whatever the clock of this host.
 */
export async function eventWriteStamp(tx: ExecuteDb): Promise<string> {
  const result = (await tx.execute(sql`select ${NOW_STAMP} as at`)) as { rows: { at: string }[] };
  const at = result.rows[0]?.at;
  if (!at) throw new Error("the Postgres clock gave no time");
  return at;
}

/**
 * The stamp of the events a transaction writes now ({@link eventWriteStamp}), recorded in
 * `trace_event_commits`: the row commits with the transaction, or not at all. Every writer of
 * `trace_events` rows inside a Postgres transaction takes its `received_at` from here.
 */
export async function stampTraceEventWrite(tx: ExecuteDb, projectId: string): Promise<string> {
  const stamp = await eventWriteStamp(tx);
  await tx.execute(sql`insert into ${traceEventCommits} (project_id, write_stamp)
    values (${projectId}::uuid, ${stamp}) on conflict do nothing`);
  return stamp;
}

/**
 * Gives the project its first `trace_event_commits` row, committed on its own before the
 * transaction that writes events (call it outside that transaction): events stamped before the
 * project's oldest row count as committed (written before the table, or pruned), so the oldest row
 * must be older than any write the table has to vouch for, the first one included.
 */
export async function anchorTraceEventCommits(db: ExecuteDb, projectId: string): Promise<void> {
  await db.execute(sql`insert into ${traceEventCommits} (project_id, write_stamp)
    select ${projectId}::uuid, ${NOW_STAMP}
    where not exists (select 1 from ${traceEventCommits} where project_id = ${projectId}::uuid)
    on conflict do nothing`);
}

/**
 * The stamps of `stamps` that no committed transaction recorded. A stamp older than the project's
 * oldest row of `trace_event_commits` is taken as committed: written before the table, or its row
 * was pruned (`pruneExpiredTraceEventCommits`), long after any retry.
 */
async function uncommittedStamps(
  db: SelectDb,
  projectId: string,
  stamps: readonly string[],
): Promise<Set<string>> {
  if (stamps.length === 0) return new Set();
  const [oldest] = await db
    .select({ stamp: sql<string | null>`min(${traceEventCommits.writeStamp})` })
    .from(traceEventCommits)
    .where(eq(traceEventCommits.projectId, projectId));
  const since = oldest?.stamp;
  if (!since) return new Set();
  const recent = [...new Set(stamps)].filter((stamp) => stamp >= since);
  if (recent.length === 0) return new Set();
  const committed = await db
    .select({ stamp: traceEventCommits.writeStamp })
    .from(traceEventCommits)
    .where(
      and(
        eq(traceEventCommits.projectId, projectId),
        inArray(traceEventCommits.writeStamp, recent),
      ),
    );
  const done = new Set(committed.map((row) => row.stamp));
  return new Set(recent.filter((stamp) => !done.has(stamp)));
}

/**
 * Runs calls that do not depend on each other at the same time: the batch holds its Postgres
 * connection while it waits for ClickHouse, so it waits for the slowest call, not for their sum.
 * It waits for every call to end before it throws the first failure: no call still writes when the
 * transaction of the batch rolls back.
 */
export async function together<T>(calls: readonly (() => Promise<T>)[]): Promise<T[]> {
  const results = await Promise.allSettled(calls.map((call) => call()));
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
  return results.map((result) => (result as PromiseFulfilledResult<T>).value);
}

/** Runs a ClickHouse read, tried three times; then it throws and fails the batch. */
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

type StoredEvent = { id: string; ingest_source: string | null; stamp: string };

/**
 * Reads what ClickHouse holds for these events and decides what the batch stores. `supersede` are
 * the `event_id`s of the batch's SDK events: the OTLP events with one of them are deleted (none when
 * `appendOnly`). `db` (the batch's transaction) reads `trace_event_commits`: a stored event that no
 * committed transaction wrote is stored again, keeping its stored hits.
 */
export async function planTraceEventsInClickHouse(
  projectId: string,
  candidates: readonly CandidateEvent[],
  {
    appendOnly,
    supersede,
    db,
  }: { appendOnly: boolean; supersede: readonly string[]; db?: SelectDb },
): Promise<ClickHousePlan> {
  const ids = candidates.map(({ row }) => row.id);
  // The two reads do not depend on each other: at the same time ({@link together}).
  const [replaced, stored] = (await together<{ id: string }[]>([
    async () =>
      appendOnly || supersede.length === 0
        ? []
        : read("trace_events", projectId, supersede.length, (client) =>
            rowsOf<{ id: string }>(
              client,
              `SELECT DISTINCT id FROM trace_events FINAL
                WHERE project_id = {projectId:String} AND ingest_source = 'otlp'
                  AND event_id IN {eventIds:Array(String)} AND is_deleted = 0`,
              { projectId, eventIds: [...new Set(supersede)] },
            ),
          ),
    () =>
      read("trace_events", projectId, ids.length, (client) =>
        rowsOf<StoredEvent>(
          client,
          `SELECT id, ingest_source, toString(received_at) AS stamp
            FROM trace_events FINAL
            WHERE project_id = {projectId:String} AND id IN {ids:Array(String)} AND is_deleted = 0`,
          { projectId, ids },
        ),
      ),
  ])) as [{ id: string }[], StoredEvent[]];
  const deleted = new Set(replaced.map((row) => row.id));
  const storedRows = stored.filter((row) => !deleted.has(row.id));
  const storedSource = new Map(storedRows.map((row) => [row.id, row.ingest_source]));
  // Written by a transaction that did not commit: stored again, as if absent, with its hits.
  const uncommitted = db
    ? await uncommittedStamps(
        db,
        projectId,
        storedRows.map((row) => row.stamp),
      )
    : new Set<string>();
  const notCommitted = new Set(
    storedRows.filter((row) => uncommitted.has(row.stamp)).map((row) => row.id),
  );

  const fresh: CandidateEvent[] = [];
  const rewritten: CandidateEvent[] = [];
  for (const candidate of candidates) {
    if (!storedSource.has(candidate.row.id)) fresh.push(candidate);
    else if (
      notCommitted.has(candidate.row.id) ||
      (!appendOnly &&
        candidate.row.ingestSource === "runtime" &&
        storedSource.get(candidate.row.id) !== "runtime")
    )
      rewritten.push(candidate);
  }

  // A rewritten event keeps its stored hits (a hit is never replaced); they take the event's new
  // time and source.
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
    pending: toStore.length > 0 || deleted.size > 0,
    write: async (receivedAt: Date | string = new Date()) => {
      if (toStore.length === 0 && deleted.size === 0) return;
      const deleteVersion = writeVersion();
      const gone = [...deleted];
      // A rewritten event that is no tool call now has none.
      const noToolCall = rewritten.filter(({ row }) => !isToolCall(row)).map(({ row }) => row.id);
      await together([
        () => remove(EVENTS, projectId, gone, deleteVersion),
        () => remove(HITS, projectId, gone, deleteVersion),
        () => remove(TOOL_CALLS, projectId, [...gone, ...noToolCall], deleteVersion),
      ]);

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
      // The hits and the tool calls together; the events only once both are stored.
      await together([
        () => writeClickHouseRows(null, HITS, projectId, hits, { now: true }),
        () => writeClickHouseRows(null, TOOL_CALLS, projectId, toolCalls, { now: true }),
      ]);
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
