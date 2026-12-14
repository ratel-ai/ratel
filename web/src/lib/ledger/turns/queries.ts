import {
  and,
  asc,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNull,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { traceEventHits, traceEvents } from "@/lib/ingest/trace-events/schema";
import { jobs } from "@/lib/jobs/schema";
import { analyzedTraceCondition } from "@/lib/platform/analysis-filter";
import { onlyReadClient } from "@/lib/platform/clickhouse/only";
import { withClickHouseWrites } from "@/lib/platform/clickhouse/write";
import { getDb } from "@/lib/platform/db/client";
import { notOnHold } from "@/lib/platform/org-hold/sql";
import { projects } from "@/lib/platform/projects/schema";
import {
  AGENT_RUN_EVENT_TYPE,
  TURN_BUILD_DUE_LIMIT,
  TURN_BUILD_ERROR_BACKOFF_MS,
  TURN_BUILD_PAGE_LIMIT,
  TURN_BUILD_SEED_WINDOW_DAYS,
  TURN_BUILD_SETTLE_MS,
  TURN_BUILD_SETTLE_POLL_MS,
  TURN_EVENT_TYPES,
  TURN_IDLE_CLOSE_MS,
} from "../constants";
import { isRunTrigger, type RunTrigger } from "../run-trigger";
import {
  type NewTraceTurnRow,
  type NewTraceTurnStepRow,
  type TraceTurnRow,
  type TraceTurnStepRow,
  traceTurnSteps,
  traceTurns,
} from "../schema";
import type {
  InvokeOutcome,
  SearchType,
  StepDraft,
  StoredTurn,
  TargetType,
  TurnDraft,
  TurnEventHit,
  TurnEventRow,
  TurnEventType,
  TurnLane,
  TurnSource,
} from "../types";
import type { ReloadReach } from "./build-turn";
import {
  chCountUnbuilt,
  chNewestReceivedFrom,
  chProjectsWithUnbuilt,
  chTurnEventHits,
  chTurnEvents,
} from "./clickhouse-reads";
import { writeTurnTracesToClickHouse } from "./clickhouse-write";
import { otlpTurnKey } from "./run-traces";
import { fillTurnSources } from "./sources";

/**
 * The database layer of the turn ledger. Every function takes an injectable `db` so the
 * build job tests against PGlite, like the rest of `lib/`. Owned (ADR-0004): the
 * run-trigger vocabulary comes from `../run-trigger` instead of the L4 signal queries.
 */

export type TraceTurnsDb = ReturnType<typeof getDb>;

/** Ids per `IN (...)` chunk, well under Postgres's bind-parameter cap. */
const ID_CHUNK = 500;
/** Turn rows per upsert statement (25 columns each). */
const TURN_UPSERT_CHUNK = 200;
/** Step rows per insert statement (30 columns each). */
const STEP_INSERT_CHUNK = 500;

// --- cursor --------------------------------------------------------------------

export interface TraceTurnsCursor {
  /** `received_at` exactly as Postgres holds it (microseconds). Compare and
   * advance with this, never with the millisecond Date. */
  raw: string;
  at: Date;
}

/** The project's build cursor, or null before the first build. */
export async function getTraceTurnsCursor(
  projectId: string,
  db: TraceTurnsDb = getDb(),
): Promise<TraceTurnsCursor | null> {
  const [row] = await db
    .select({
      raw: sql<string | null>`${projects.traceTurnsBuiltThrough}::text`,
      at: projects.traceTurnsBuiltThrough,
    })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!row?.raw || !row.at) return null;
  return { raw: row.raw, at: row.at };
}

/** A cursor value as a SQL timestamptz: a string is the DB's own text, cast back
 * without losing the microseconds a JS Date cannot carry. */
function cursorValue(through: Date | string): SQL {
  return typeof through === "string" ? sql`${through}::timestamptz` : sql`${through}`;
}

function advanceCursorSet(through: Date | string) {
  const value = cursorValue(through);
  // Never backwards: two runs racing must not rewind it.
  return {
    traceTurnsBuiltThrough: sql`greatest(coalesce(${projects.traceTurnsBuiltThrough}, ${value}), ${value})`,
  };
}

// --- event pager ---------------------------------------------------------------

export interface TurnEventPageRow extends TurnEventRow {
  /** `received_at` as Postgres text, for the cursor. */
  receivedAtRaw: string;
  /**
   * The edition stored this event's trace without analyzing it: no turn is built from it. Read in
   * the page's own query, so the cursor still moves past it. Absent: not skipped.
   */
  analysisSkipped?: boolean;
}

/**
 * How a page read waits for the open transactions that started before rows it can already see.
 * The defaults are the build's; a test that runs no concurrent transaction needs none of them.
 */
export interface TurnEventsSettle {
  /** The longest wait. 0: read up to the horizon and do not wait. */
  waitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * One page of turn events received after `since`, oldest first by
 * `(received_at, event time, id)`, and received before the horizon (`turnEventsHorizon`).
 *
 * `received_at` is the start of the ingest transaction, not its commit. A batch that commits
 * after this read can still hold rows older than rows this read sees. A page that went past
 * them would move the cursor past them, and no later build would read them. So a page stops at
 * the horizon: before every transaction that can still add rows. When the page is short and
 * rows past the horizon are already visible, it waits up to `settle.waitMs` until the horizon
 * passes them, so that the build that ingest asks for after a commit also reads that commit.
 * When the wait ends first, the build of the transaction that held it back reads them.
 *
 * Tie completion: every event of one ingest request shares the insert transaction's
 * `received_at`, so a page that ends mid-timestamp would split a batch, and the strict
 * `>` cursor would then skip the rest of it forever. When a page comes back full, the
 * remainder of the last timestamp is appended, so the cursor always lands on a complete
 * boundary. A page is therefore at most `limit + one batch`.
 *
 * Call it outside a transaction: each statement must see the transactions that are open now.
 */
export async function listTurnEventsPage(
  projectId: string,
  since: Date | string,
  db: TraceTurnsDb = getDb(),
  limit: number = TURN_BUILD_PAGE_LIMIT,
  settle: TurnEventsSettle = {},
): Promise<TurnEventPageRow[]> {
  const waitMs = settle.waitMs ?? TURN_BUILD_SETTLE_MS;
  const pollMs = settle.pollMs ?? TURN_BUILD_SETTLE_POLL_MS;
  const sleep = settle.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  // ClickHouse is the only store of the events (`telemetry.clickhouse.only`). Its writers hold the
  // same lock of `trace_events` (`lockTraceEventWrites`), so the horizon is the same.
  const client = await onlyReadClient();
  if (client) {
    let held: string | null = null;
    for (let waited = 0; ; waited += pollMs) {
      const horizon = await turnEventsHorizon(db, held);
      const rows = await chTurnEvents(client, db, projectId, {
        after: since,
        before: horizon.before,
        limit,
      });
      const last = rows[rows.length - 1];
      if (rows.length >= limit && last) {
        const seen = new Set(rows.map((r) => r.id));
        const rest = await chTurnEvents(client, db, projectId, { at: last.receivedAtRaw });
        return rows.concat(rest.filter((r) => !seen.has(r.id)));
      }
      if (held === null) held = await chNewestReceivedFrom(client, projectId, horizon.before);
      else if (horizon.covers) return rows;
      if (held === null || waited >= waitMs) return rows;
      await sleep(pollMs);
    }
  }
  const after = cursorValue(since);
  const analyzed = await analyzedTraceCondition(projectId, traceEvents.traceId);
  const columns = {
    id: traceEvents.id,
    type: traceEvents.type,
    sessionId: traceEvents.sessionId,
    sourceId: traceEvents.sourceId,
    ingestSource: traceEvents.ingestSource,
    occurredAt: traceEvents.occurredAt,
    receivedAt: traceEvents.receivedAt,
    receivedAtRaw: sql<string>`${traceEvents.receivedAt}::text`,
    // Envelope field.
    turnId: sql<string | null>`${traceEvents.payload} ->> 'turn_id'`,
    invocationId: traceEvents.invocationId,
    traceId: traceEvents.traceId,
    toolId: traceEvents.toolId,
    skillId: traceEvents.skillId,
    query: traceEvents.query,
    topK: traceEvents.topK,
    hitCount: traceEvents.hitCount,
    tookMs: traceEvents.tookMs,
    endUserId: traceEvents.endUserId,
    // Set by OTLP ingest on a tool call that is its trace's root span.
    rootTool: sql<boolean>`coalesce((${traceEvents.payload} ->> 'root_tool') = 'true', false)`,
    // An agent run that failed (RC-742).
    failed: sql<boolean>`(${traceEvents.type} = ${AGENT_RUN_EVENT_TYPE} and ${traceEvents.errorMessage} is not null)`,
    // An agent run's agent name (RC-747): its step's target id.
    agent: sql<
      string | null
    >`case when ${traceEvents.type} = ${AGENT_RUN_EVENT_TYPE} then ${traceEvents.payload} ->> 'agent' end`,
    analysisSkipped: analyzed ? sql<boolean>`not ${analyzed}` : sql<boolean>`false`,
  };
  const inTypes = inArray(traceEvents.type, [...TURN_EVENT_TYPES]);
  const eventTime = sql`coalesce(${traceEvents.occurredAt}, ${traceEvents.receivedAt})`;
  // The newest row past the horizon at the first short read: the wait ends once the horizon passes it.
  let held: string | null = null;
  for (let waited = 0; ; waited += pollMs) {
    const horizon = await turnEventsHorizon(db, held);
    const page = await db
      .select(columns)
      .from(traceEvents)
      .where(
        and(
          eq(traceEvents.projectId, projectId),
          inTypes,
          sql`${traceEvents.receivedAt} > ${after}`,
          sql`${traceEvents.receivedAt} < ${horizon.before}::timestamptz`,
        ),
      )
      .orderBy(asc(traceEvents.receivedAt), asc(eventTime), asc(traceEvents.id))
      .limit(limit);
    const rows = page.map(toPageRow);
    const last = rows[rows.length - 1];
    if (rows.length >= limit && last) {
      // Re-read the whole last timestamp rather than "after the last id": the
      // page's tail is ordered by event time, not id, so an id cut would be wrong.
      const seen = new Set(rows.map((r) => r.id));
      const rest = await db
        .select(columns)
        .from(traceEvents)
        .where(
          and(
            eq(traceEvents.projectId, projectId),
            inTypes,
            sql`${traceEvents.receivedAt} = ${last.receivedAtRaw}::timestamptz`,
          ),
        )
        .orderBy(asc(eventTime), asc(traceEvents.id));
      return rows.concat(rest.map(toPageRow).filter((r) => !seen.has(r.id)));
    }
    if (held === null) held = await newestReceivedFrom(db, projectId, horizon.before);
    else if (horizon.covers) return rows;
    if (held === null || waited >= waitMs) return rows;
    await sleep(pollMs);
  }
}

/**
 * The newest `received_at` a build may read up to (exclusive), as Postgres text: now, or the
 * start of an earlier transaction that can still commit turn events. Such a transaction is one
 * that holds a write lock on `trace_events`, at any age, or any transaction younger than
 * {@link TURN_BUILD_SETTLE_MS}: an ingest takes its `received_at` when it starts and its lock
 * only at its first write. A writer whose start this role cannot see holds the build at once.
 * `covers`: the horizon is past `held`.
 *
 * Its own statement, before the read: a statement takes its snapshot before it reads the
 * activity, so a transaction that commits in between would be neither seen nor waited for.
 */
async function turnEventsHorizon(
  db: TraceTurnsDb,
  held: string | null,
): Promise<{ before: string; covers: boolean }> {
  const result = await db.execute(sql`
    with horizon as (
      select least(
        now(),
        (select min(coalesce(a.xact_start, '-infinity'::timestamptz))
          from pg_locks l left join pg_stat_activity a on a.pid = l.pid
          where l.locktype = 'relation'
            and l.database = (select oid from pg_database where datname = current_database())
            and l.relation = 'trace_events'::regclass
            and l.mode = 'RowExclusiveLock'
            and l.pid is distinct from pg_backend_pid()),
        (select min(a.xact_start) from pg_stat_activity a
          where a.datname = current_database()
            and a.backend_type = 'client backend'
            and a.pid <> pg_backend_pid()
            and a.xact_start > now() - make_interval(secs => ${TURN_BUILD_SETTLE_MS / 1000}))
      ) as at
    )
    select at::text as before, coalesce(at > ${held}::timestamptz, false) as covers from horizon`);
  // `execute` gives `{ rows }` on both drivers (node-postgres and PGlite).
  const [row] = ((result as { rows?: unknown[] }).rows ?? result) as Array<{
    before: string;
    covers: boolean;
  }>;
  if (!row) throw new Error("turn events horizon returned no row");
  return row;
}

/** The newest `received_at` of the project's visible turn events from `from` on, or null when none. */
async function newestReceivedFrom(
  db: TraceTurnsDb,
  projectId: string,
  from: string,
): Promise<string | null> {
  const [row] = await db
    .select({ at: sql<string | null>`max(${traceEvents.receivedAt})::text` })
    .from(traceEvents)
    .where(
      and(
        eq(traceEvents.projectId, projectId),
        inArray(traceEvents.type, [...TURN_EVENT_TYPES]),
        sql`${traceEvents.receivedAt} >= ${from}::timestamptz`,
      ),
    );
  return row?.at ?? null;
}

function toPageRow<T extends { receivedAt: Date | string; occurredAt: Date | string | null }>(
  r: T,
): Omit<T, "receivedAt" | "occurredAt"> & { receivedAt: Date; occurredAt: Date | null } {
  return {
    ...r,
    receivedAt: r.receivedAt instanceof Date ? r.receivedAt : new Date(r.receivedAt),
    occurredAt:
      r.occurredAt === null
        ? null
        : r.occurredAt instanceof Date
          ? r.occurredAt
          : new Date(r.occurredAt),
  };
}

/** Ranked hits for a set of search events, keyed by event id, rank ascending. */
export async function listTurnEventHits(
  eventIds: readonly string[],
  db: TraceTurnsDb = getDb(),
): Promise<Map<string, TurnEventHit[]>> {
  const client = await onlyReadClient();
  if (client) return chTurnEventHits(client, eventIds);
  const out = new Map<string, TurnEventHit[]>();
  for (const ids of chunked(eventIds, ID_CHUNK)) {
    const rows = await db
      .select({
        traceEventId: traceEventHits.traceEventId,
        rank: traceEventHits.rank,
        targetType: traceEventHits.targetType,
        targetId: traceEventHits.targetId,
        score: traceEventHits.score,
      })
      .from(traceEventHits)
      .where(inArray(traceEventHits.traceEventId, [...ids]))
      .orderBy(asc(traceEventHits.traceEventId), asc(traceEventHits.rank));
    for (const row of rows) {
      const list = out.get(row.traceEventId) ?? [];
      list.push({
        rank: row.rank,
        targetType: row.targetType,
        targetId: row.targetId,
        score: row.score,
      });
      out.set(row.traceEventId, list);
    }
  }
  return out;
}

// --- ledger reads ----------------------------------------------------------------

/**
 * The stored turns a page can change: for the page's sessions, every open turn, the
 * idle-closed one (new events may continue it), any turn whose declared key the page
 * names again (a late event of a declared turn), and the closed turns within the page's
 * {@link ReloadReach}: every turn that ended inside the gateway dedupe window, and in a
 * session still holding an unpaired `invoke_start` inside the pairing window, every turn
 * that ended since then. Both reach predicates run on the `(project_id, session_id, ...)`
 * indexes and are bounded by the page's sessions and a window of minutes.
 */
export async function loadReloadableTurns(
  projectId: string,
  sessionIds: readonly string[],
  declaredKeys: readonly string[],
  reach: ReloadReach | null,
  db: TraceTurnsDb = getDb(),
): Promise<StoredTurn[]> {
  const turns: StoredTurn[] = [];
  for (const sessions of chunked(sessionIds, ID_CHUNK)) {
    const reachable = reach ? reachPredicate(projectId, sessions, reach, db) : undefined;
    const rows = await db
      .select(STORED_TURN)
      .from(traceTurns)
      .where(
        and(
          eq(traceTurns.projectId, projectId),
          inArray(traceTurns.sessionId, [...sessions]),
          or(
            eq(traceTurns.status, "open"),
            eq(traceTurns.endedBy, "idle"),
            declaredKeys.length > 0 ? inArray(traceTurns.turnKey, [...declaredKeys]) : undefined,
            reachable,
          ),
        ),
      )
      .orderBy(asc(traceTurns.startedAt), asc(traceTurns.id));
    turns.push(...rows.map(toStoredTurn));
  }
  return withSteps(turns, db);
}

/**
 * The stored turns of the page's OTLP traces, whatever session holds them: every turn of a trace
 * whose run is in the page (`runTraceIds`), and of the other traces the turn that already holds the
 * run. One run is one turn (`run-traces.ts`), so a run can move what its trace's tool calls built
 * before it, and a late tool call must find the turn of its run. Reads on
 * `trace_turns_project_turn_key_idx`.
 */
export async function loadRunTraceTurns(
  projectId: string,
  traceIds: readonly string[],
  runTraceIds: ReadonlySet<string>,
  db: TraceTurnsDb = getDb(),
): Promise<StoredTurn[]> {
  const turns: StoredTurn[] = [];
  for (const ids of chunked(traceIds, ID_CHUNK)) {
    const runKeys = ids.filter((id) => runTraceIds.has(id)).map(otlpTurnKey);
    const holdsRun = exists(
      db
        .select({ one: sql`1` })
        .from(traceTurnSteps)
        .where(and(eq(traceTurnSteps.turnId, traceTurns.id), eq(traceTurnSteps.kind, "agent"))),
    );
    const rows = await db
      .select(STORED_TURN)
      .from(traceTurns)
      .where(
        and(
          eq(traceTurns.projectId, projectId),
          inArray(traceTurns.turnKey, ids.map(otlpTurnKey)),
          or(runKeys.length > 0 ? inArray(traceTurns.turnKey, runKeys) : undefined, holdsRun),
        ),
      )
      .orderBy(asc(traceTurns.startedAt), asc(traceTurns.id));
    turns.push(...rows.map(toStoredTurn));
  }
  return withSteps(turns, db);
}

const STORED_TURN = {
  id: traceTurns.id,
  sessionId: traceTurns.sessionId,
  sourceId: traceTurns.sourceId,
  turnKey: traceTurns.turnKey,
  turnSource: traceTurns.turnSource,
  lane: traceTurns.lane,
  endUserKey: traceTurns.endUserKey,
};

function toStoredTurn(row: Pick<TraceTurnRow, keyof typeof STORED_TURN>): StoredTurn {
  return {
    ...row,
    turnSource: row.turnSource as TurnSource,
    lane: row.lane as TurnLane,
    steps: [],
  };
}

async function withSteps(turns: StoredTurn[], db: TraceTurnsDb): Promise<StoredTurn[]> {
  if (turns.length === 0) return turns;
  const steps = await loadSteps(
    turns.map((t) => t.id),
    db,
  );
  return turns.map((t) => ({ ...t, steps: steps.get(t.id) ?? [] }));
}

/** The closed turns a page reaches (see {@link reloadReach}), for one chunk of sessions.
 * The pending-start subquery is uncorrelated: it names the sessions once, and the outer
 * predicate takes every turn of those that ended since. */
function reachPredicate(
  projectId: string,
  sessions: readonly string[],
  reach: ReloadReach,
  db: TraceTurnsDb,
): SQL | undefined {
  const pendingSessions = db
    .selectDistinct({ sessionId: traceTurns.sessionId })
    .from(traceTurns)
    .innerJoin(traceTurnSteps, eq(traceTurnSteps.turnId, traceTurns.id))
    .where(
      and(
        eq(traceTurns.projectId, projectId),
        inArray(traceTurns.sessionId, [...sessions]),
        gte(traceTurns.endedAt, reach.pairingFloor),
        eq(traceTurnSteps.eventType, "invoke_start"),
        isNull(traceTurnSteps.endTraceEventId),
        gte(traceTurnSteps.occurredAt, reach.pairingFloor),
      ),
    );
  return or(
    gte(traceTurns.endedAt, reach.gatewayFloor),
    and(
      gte(traceTurns.endedAt, reach.pairingFloor),
      inArray(traceTurns.sessionId, pendingSessions),
    ),
  );
}

async function loadSteps(
  turnIds: readonly string[],
  db: TraceTurnsDb,
): Promise<Map<string, StepDraft[]>> {
  const out = new Map<string, StepDraft[]>();
  for (const ids of chunked(turnIds, ID_CHUNK)) {
    const rows = await db
      .select()
      .from(traceTurnSteps)
      .where(inArray(traceTurnSteps.turnId, [...ids]))
      .orderBy(asc(traceTurnSteps.turnId), asc(traceTurnSteps.ordinal));
    for (const row of rows) {
      const list = out.get(row.turnId) ?? [];
      list.push(toStepDraft(row));
      out.set(row.turnId, list);
    }
  }
  return out;
}

/** A stored step row as the pure builder's shape. */
export function toStepDraft(row: TraceTurnStepRow): StepDraft {
  return {
    ordinal: row.ordinal,
    kind: row.kind as StepDraft["kind"],
    eventType: row.eventType as TurnEventType,
    traceEventId: row.traceEventId,
    endTraceEventId: row.endTraceEventId,
    declared: row.declared,
    occurredAt: row.occurredAt,
    receivedAt: row.receivedAt,
    endOccurredAt: row.endOccurredAt,
    endReceivedAt: row.endReceivedAt,
    gapMs: row.gapMs,
    searchOrdinal: row.searchOrdinal,
    searchType: row.searchType as SearchType | null,
    queryHash: row.queryHash,
    topK: row.topK,
    hitCount: row.hitCount,
    hitIds: row.hitIds,
    hitScores: row.hitScores,
    targetType: row.targetType as TargetType | null,
    targetId: row.targetId,
    invocationId: row.invocationId,
    outcome: row.outcome as InvokeOutcome | null,
    tookMs: row.tookMs,
    offeredByOrdinal: row.offeredByOrdinal,
    offeredSearchOrdinal: row.offeredSearchOrdinal,
    offeredRank: row.offeredRank,
    firstSearchRank: row.firstSearchRank,
  };
}

// --- ledger writes -------------------------------------------------------------

export interface WriteTurnPageInput {
  projectId: string;
  turns: readonly TurnDraft[];
  orphanedTurnIds: readonly string[];
  /** The page's last `received_at`, as Postgres text. */
  through: string;
  now: Date;
}

/**
 * Persist one page in one transaction: upsert every re-derived turn by
 * `(project, session, turn_key)`, replace its steps, fill its source (`sources.ts`), drop
 * orphaned turns, and advance the cursor. A crash anywhere leaves the page unwritten and the cursor where it was, so the
 * next run redoes exactly this page.
 */
export async function writeTurnPage(
  input: WriteTurnPageInput,
  db: TraceTurnsDb = getDb(),
): Promise<{ turnsWritten: number; stepsWritten: number }> {
  return withClickHouseWrites(db, () =>
    db.transaction(async (tx) => {
      if (input.orphanedTurnIds.length > 0) {
        for (const ids of chunked(input.orphanedTurnIds, ID_CHUNK)) {
          await writeTurnTracesToClickHouse(tx, input.projectId, ids);
          await tx.delete(traceTurns).where(inArray(traceTurns.id, [...ids]));
        }
      }
      let stepsWritten = 0;
      for (const chunk of chunked(input.turns, TURN_UPSERT_CHUNK)) {
        const written = await tx
          .insert(traceTurns)
          .values(chunk.map((turn) => toTurnRow(input.projectId, turn, input.now)))
          .onConflictDoUpdate({
            target: [traceTurns.projectId, traceTurns.sessionId, traceTurns.turnKey],
            set: {
              sourceId: excluded(traceTurns.sourceId),
              turnSource: excluded(traceTurns.turnSource),
              lane: excluded(traceTurns.lane),
              endUserKey: excluded(traceTurns.endUserKey),
              status: excluded(traceTurns.status),
              endedBy: excluded(traceTurns.endedBy),
              startedAt: excluded(traceTurns.startedAt),
              endedAt: excluded(traceTurns.endedAt),
              lastReceivedAt: excluded(traceTurns.lastReceivedAt),
              searchCount: excluded(traceTurns.searchCount),
              invokeCount: excluded(traceTurns.invokeCount),
              errorCount: excluded(traceTurns.errorCount),
              distinctTools: excluded(traceTurns.distinctTools),
              reSearchCount: excluded(traceTurns.reSearchCount),
              hitsTotal: excluded(traceTurns.hitsTotal),
              abandoned: excluded(traceTurns.abandoned),
              detour: excluded(traceTurns.detour),
              firstTry: excluded(traceTurns.firstTry),
              clockSuspect: excluded(traceTurns.clockSuspect),
              updatedAt: excluded(traceTurns.updatedAt),
            },
          })
          .returning({
            id: traceTurns.id,
            sessionId: traceTurns.sessionId,
            turnKey: traceTurns.turnKey,
          });
        const idByKey = new Map(written.map((w) => [`${w.sessionId}\u0000${w.turnKey}`, w.id]));
        const turnIds = [...idByKey.values()];
        // The traces of the old steps and of the new ones get their task list again (ADR-0025).
        await writeTurnTracesToClickHouse(tx, input.projectId, turnIds);
        await tx.delete(traceTurnSteps).where(inArray(traceTurnSteps.turnId, turnIds));
        const steps = chunk.flatMap((turn) => {
          const turnId = idByKey.get(`${turn.sessionId}\u0000${turn.turnKey}`);
          if (!turnId) throw new Error("trace turn upsert returned no id for a written turn");
          return turn.steps.map((step) => toStepRow(input.projectId, turnId, step));
        });
        for (const rows of chunked(steps, STEP_INSERT_CHUNK)) {
          await tx.insert(traceTurnSteps).values(rows);
        }
        await writeTurnTracesToClickHouse(tx, input.projectId, turnIds);
        // The source reads the traces of the steps just written (FCI-82).
        await fillTurnSources(tx, input.projectId, turnIds);
        stepsWritten += steps.length;
      }
      await tx
        .update(projects)
        .set(advanceCursorSet(input.through))
        .where(eq(projects.id, input.projectId));
      return { turnsWritten: input.turns.length, stepsWritten };
    }),
  );
}

/** The value the conflicting insert carried for a column. */
function excluded(column: AnyPgColumn): SQL {
  return sql.raw(`excluded."${column.name}"`);
}

function toTurnRow(projectId: string, turn: TurnDraft, now: Date): NewTraceTurnRow {
  return {
    projectId,
    sessionId: turn.sessionId,
    sourceId: turn.sourceId,
    turnKey: turn.turnKey,
    turnSource: turn.turnSource,
    lane: turn.lane,
    endUserKey: turn.endUserKey,
    status: turn.status,
    endedBy: turn.endedBy,
    startedAt: turn.startedAt,
    endedAt: turn.endedAt,
    lastReceivedAt: turn.lastReceivedAt,
    searchCount: turn.searchCount,
    invokeCount: turn.invokeCount,
    errorCount: turn.errorCount,
    distinctTools: turn.distinctTools,
    reSearchCount: turn.reSearchCount,
    hitsTotal: turn.hitsTotal,
    abandoned: turn.abandoned,
    detour: turn.detour,
    firstTry: turn.firstTry,
    clockSuspect: turn.clockSuspect,
    updatedAt: now,
  };
}

function toStepRow(projectId: string, turnId: string, step: StepDraft): NewTraceTurnStepRow {
  return { ...step, projectId, turnId };
}

/** Close open turns whose session has been quiet since `idleBefore`. */
export async function closeIdleTraceTurns(
  projectId: string,
  idleBefore: Date,
  now: Date,
  db: TraceTurnsDb = getDb(),
): Promise<number> {
  // clickhouse-write: closing a turn changes no task, so no trace's task list.
  const closed = await db
    .update(traceTurns)
    .set({ status: "closed", endedBy: "idle", updatedAt: now })
    .where(
      and(
        eq(traceTurns.projectId, projectId),
        eq(traceTurns.status, "open"),
        sql`${traceTurns.lastReceivedAt} < ${idleBefore}`,
      ),
    )
    .returning({ id: traceTurns.id });
  return closed.length;
}

// --- jobs ------------------------------------------------------------------------

/**
 * What a queued build carries: `reading` asks for a signal run with that trigger once
 * the build has caught up, so the run reads every turn the build wrote rather than
 * racing it (`build-job.ts`).
 */
export interface BuildJobRequest {
  reading?: RunTrigger;
}

/**
 * Enqueue a `build_trace_turns` job, coalesced: the partial unique index
 * `jobs_build_trace_turns_queued_idx` allows one *queued* build per project, so under
 * concurrent ingest the insert no-ops and this returns null. A running build does not
 * block a new queued one, so a batch that lands mid-run still gets a follow-up. A request
 * for a reading is never dropped: it is merged into the queued build when there is one
 * (and that build's id returned).
 */
export async function enqueueBuildTraceTurnsJob(
  projectId: string,
  db: TraceTurnsDb = getDb(),
  request: BuildJobRequest = {},
): Promise<{ id: string } | null> {
  if (!request.reading) {
    const rows = await db
      .insert(jobs)
      .values({ projectId, kind: "build_trace_turns", status: "queued", payload: null })
      .onConflictDoNothing()
      .returning({ id: jobs.id });
    return rows[0] ?? null;
  }
  const payload = { reading: request.reading };
  const rows = await db
    .insert(jobs)
    .values({ projectId, kind: "build_trace_turns", status: "queued", payload })
    .onConflictDoUpdate({
      target: [jobs.projectId, jobs.kind],
      targetWhere: sql`${jobs.status} = 'queued' and ${jobs.kind} = 'build_trace_turns'`,
      set: {
        payload: sql`coalesce(${jobs.payload}, '{}'::jsonb) || ${JSON.stringify(payload)}::jsonb`,
      },
    })
    .returning({ id: jobs.id });
  return rows[0] ?? null;
}

/** The request a build job's payload carries; anything unknown asks for nothing. */
export function parseBuildJobRequest(payload: unknown): BuildJobRequest {
  const reading =
    payload && typeof payload === "object" ? (payload as { reading?: unknown }).reading : undefined;
  return isRunTrigger(reading) ? { reading } : {};
}

/**
 * Turn events received after `since` (the build cursor) and not yet built, counted up to
 * `cap`: the backlog a signal run starting now cannot read. Rides the
 * `(project_id, received_at)` index of turn events.
 */
export async function countUnbuiltTurnEvents(
  projectId: string,
  since: Date | string,
  cap: number,
  db: TraceTurnsDb = getDb(),
): Promise<number> {
  const client = await onlyReadClient();
  if (client) return chCountUnbuilt(client, projectId, since, cap);
  const unbuilt = db
    .select({ one: sql`1` })
    .from(traceEvents)
    .where(
      and(
        eq(traceEvents.projectId, projectId),
        inArray(traceEvents.type, [...TURN_EVENT_TYPES]),
        sql`${traceEvents.receivedAt} > ${cursorValue(since)}`,
      ),
    )
    .limit(cap)
    .as("unbuilt");
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(unbuilt);
  return row?.n ?? 0;
}

export interface DueTraceTurnBuildOptions {
  windowDays?: number;
  errorBackoffMs?: number;
  idleCloseMs?: number;
  limit?: number;
  now?: Date;
}

/**
 * The cron safety net's candidates: projects with turn events past their build cursor
 * (or inside the seed window when it is null), or with open turns gone idle that no build
 * has closed yet. Skips projects with a queued build and those whose last build errored
 * within the backoff. Projects that have built before come first, most behind first.
 */
export async function listProjectsDueTraceTurnBuild(
  db: TraceTurnsDb = getDb(),
  options: DueTraceTurnBuildOptions = {},
): Promise<Array<{ id: string }>> {
  const now = options.now ?? new Date();
  const windowStart = new Date(
    now.getTime() - (options.windowDays ?? TURN_BUILD_SEED_WINDOW_DAYS) * 86_400_000,
  );
  const backoffStart = new Date(
    now.getTime() - (options.errorBackoffMs ?? TURN_BUILD_ERROR_BACKOFF_MS),
  );
  const idleBefore = new Date(now.getTime() - (options.idleCloseMs ?? TURN_IDLE_CLOSE_MS));
  const client = await onlyReadClient();
  if (client) return dueWithClickHouse(client, db, options, windowStart, backoffStart, idleBefore);
  const unbuiltEvents = exists(
    db
      .select({ one: sql`1` })
      .from(traceEvents)
      .where(
        and(
          eq(traceEvents.projectId, projects.id),
          inArray(traceEvents.type, [...TURN_EVENT_TYPES]),
          sql`${traceEvents.receivedAt} > coalesce(${projects.traceTurnsBuiltThrough}, ${windowStart})`,
        ),
      ),
  );
  const idleOpenTurns = exists(
    db
      .select({ one: sql`1` })
      .from(traceTurns)
      .where(
        and(
          eq(traceTurns.projectId, projects.id),
          eq(traceTurns.status, "open"),
          sql`${traceTurns.lastReceivedAt} < ${idleBefore}`,
        ),
      ),
  );
  return db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        notOnHold(projects.id),
        or(unbuiltEvents, idleOpenTurns),
        ...buildJobFree(db, backoffStart),
      ),
    )
    .orderBy(sql`${projects.traceTurnsBuiltThrough} asc nulls last`, asc(projects.id))
    .limit(options.limit ?? TURN_BUILD_DUE_LIMIT);
}

/**
 * `listProjectsDueTraceTurnBuild` with the events in ClickHouse: the projects with no queued build
 * and no recent failed one come from Postgres with their cursors; ClickHouse says which of them have
 * turn events past their cursor; the idle open turns are Postgres's. Same order and limit.
 */
async function dueWithClickHouse(
  client: NonNullable<Awaited<ReturnType<typeof onlyReadClient>>>,
  db: TraceTurnsDb,
  options: DueTraceTurnBuildOptions,
  windowStart: Date,
  backoffStart: Date,
  idleBefore: Date,
): Promise<Array<{ id: string }>> {
  const candidates = await db
    .select({
      id: projects.id,
      cursor: sql<string>`coalesce(${projects.traceTurnsBuiltThrough}, ${windowStart})::text`,
      idle: exists(
        db
          .select({ one: sql`1` })
          .from(traceTurns)
          .where(
            and(
              eq(traceTurns.projectId, projects.id),
              eq(traceTurns.status, "open"),
              sql`${traceTurns.lastReceivedAt} < ${idleBefore}`,
            ),
          ),
      ).mapWith(Boolean),
    })
    .from(projects)
    .where(and(notOnHold(projects.id), ...buildJobFree(db, backoffStart)))
    .orderBy(sql`${projects.traceTurnsBuiltThrough} asc nulls last`, asc(projects.id));
  const unbuilt = await chProjectsWithUnbuilt(
    client,
    new Map(candidates.map((project) => [project.id, project.cursor])),
  );
  return candidates
    .filter((project) => project.idle || unbuilt.has(project.id))
    .slice(0, options.limit ?? TURN_BUILD_DUE_LIMIT)
    .map((project) => ({ id: project.id }));
}

/** A project with no queued build and no build that failed since `backoffStart`. */
function buildJobFree(db: TraceTurnsDb, backoffStart: Date): SQL[] {
  return [
    notExists(
      db
        .select({ one: sql`1` })
        .from(jobs)
        .where(
          and(
            eq(jobs.projectId, projects.id),
            eq(jobs.kind, "build_trace_turns"),
            eq(jobs.status, "queued"),
          ),
        ),
    ),
    notExists(
      db
        .select({ one: sql`1` })
        .from(jobs)
        .where(
          and(
            eq(jobs.projectId, projects.id),
            eq(jobs.kind, "build_trace_turns"),
            eq(jobs.status, "error"),
            gt(jobs.finishedAt, backoffStart),
          ),
        ),
    ),
  ];
}

function* chunked<T>(items: readonly T[], size: number): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) yield items.slice(i, i + size);
}
