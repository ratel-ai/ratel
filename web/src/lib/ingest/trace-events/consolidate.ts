import { and, eq, inArray, sql } from "drizzle-orm";
import { buildLogRow, logsReader } from "@/lib/ingest/otlp/clickhouse-write";
import type { NewOtelLog } from "@/lib/ingest/otlp/schema";
import { runtimeEventSources } from "@/lib/ingest/runtime-events/schema";
import {
  anchorTraceEventCommits,
  lockTraceEventWrites,
  planTraceEventsInClickHouse,
  stampTraceEventWrite,
  storedRuntimeEventIds,
} from "@/lib/ingest/trace-events/clickhouse-only";
import { deterministicEventId, type ParsedTraceEvent } from "@/lib/ingest/trace-events/parse";
import {
  intentGraphRuntimeStatus,
  type NewIntentGraphRuntimeStatusRow,
  type NewTraceEvent,
  toolUsageCounters,
} from "@/lib/ingest/trace-events/schema";
import { AGENT_RUN_EVENT_TYPE } from "@/lib/ingest/trace-events/turns-schedule";
import {
  type BuiltRow,
  pgJsonText,
  storedClickHouseKeys,
  storedClickHouseRows,
  withOnlyRetries,
  writeVersion,
} from "@/lib/platform/clickhouse/only";
import { withClickHouseWrites, writeClickHouseRows } from "@/lib/platform/clickhouse/write";
import { type getDb, type PoolStats, poolStats } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { storableRow } from "@/lib/platform/storable";

export type TraceEventIngestDb = Pick<ReturnType<typeof getDb>, "select" | "insert"> &
  Partial<Pick<ReturnType<typeof getDb>, "delete" | "transaction" | "execute">>;

export type ConsolidateTraceEventsOptions = {
  /**
   * Whether a source's facts era suppresses post-era OTLP derivations.
   * Exact-dupe protection by runtime event id applies regardless. Defaults to
   * true; only the integration tests turn it off.
   */
  factsEraSupersede?: boolean;
  /**
   * Keep the per-runtime ranking-status row and the graphs' live state from
   * `usage_ranking_status` events. Off, the events are stored like any other
   * and nothing else is written: the row and the live sync serve the
   * intent graph, so the route turns it on when the batch holds a
   * `usage_ranking_status` event.
   */
  intentGraphRuntimeStatus?: boolean;
  /**
   * Recompute the graphs' live state after a runtime's ranking status changed. The intent graph
   * owns it; absent until that module lands, so only the status row is kept.
   */
  syncIntentGraphLive?: (
    projectId: string,
    tx: TraceTransaction | TraceEventIngestDb,
  ) => Promise<void>;
  /**
   * Only add rows (RC-590, `ApiKeyPolicy.appendOnlyIngest`): an event never
   * deletes or replaces a stored row, never opens its source's facts era
   * (which would hide that source's OTLP-derived rows), never merges into a
   * stored log row and never writes the ranking status. What a shippable key
   * sends is kept, and changes nothing else.
   */
  appendOnly?: boolean;
  /**
   * When a queued batch was accepted (ADR-0010): the clock that bounds the facts' timestamps, so
   * that a late run gives the same rows. Absent, the time of the transaction.
   */
  receivedAt?: Date;
  /** Gets the timing of the batch in place of the log line (`trace_batch_stored`): for tests. */
  onTiming?: (timing: TraceBatchTiming) => void;
};

/** The part of a batch that a time belongs to, in order. */
export type TraceBatchPhase = "wait" | "lock" | "read" | "postgres" | "write" | "commit" | "after";

/**
 * Where the time of one batch went, in ms. The batch holds one pooled Postgres connection, in an
 * open transaction, for `holdMs`: the pool is small, so this is what other work waits for.
 */
export type TraceBatchTiming = {
  projectId: string;
  /** The events of the batch, and how many of them it stored. */
  events: number;
  accepted: number;
  /** Until the transaction began: the wait for a pooled connection, and `BEGIN`. */
  waitMs: number;
  /** From the start of the transaction to its commit or rollback. */
  holdMs: number;
  /** Inside the hold: the locks, the ClickHouse reads of the plan, the Postgres writes, the ClickHouse writes. */
  lockMs: number;
  readMs: number;
  postgresMs: number;
  writeMs: number;
  /** The whole batch, with the ClickHouse writes that follow the commit. */
  totalMs: number;
  /** The phase a failed batch stopped in. */
  failedIn?: TraceBatchPhase;
  /** The fill level of the process's pool when the batch ended. */
  pool?: PoolStats;
};

const logger = getLogger("ingest/trace-events");

function logTraceBatch(timing: TraceBatchTiming): void {
  if (timing.failedIn) logger.warn(timing, "trace_batch_failed");
  else logger.info(timing, "trace_batch_stored");
}

const PHASE_FIELD = {
  lock: "lockMs",
  read: "readMs",
  postgres: "postgresMs",
  write: "writeMs",
} as const;

/** The clock of one batch: {@link TraceBatchTiming} from the phases it was told of. */
function traceBatchClock(projectId: string, events: number) {
  const started = performance.now();
  const spent = { lockMs: 0, readMs: 0, postgresMs: 0, writeMs: 0 };
  let phase: TraceBatchPhase = "wait";
  let phaseStarted = started;
  let held: number | undefined;
  let released: number | undefined;
  const close = (now: number) => {
    if (phase in PHASE_FIELD)
      spent[PHASE_FIELD[phase as keyof typeof PHASE_FIELD]] += now - phaseStarted;
  };
  const ms = (value: number) => Math.round(value * 10) / 10;
  return {
    /** The batch is in `next` from now on. The first phase after `wait` starts the hold. */
    enter(next: TraceBatchPhase) {
      const now = performance.now();
      close(now);
      if (phase === "wait") held = now;
      if (next === "after") released = now;
      phase = next;
      phaseStarted = now;
    },
    timing(accepted: number, failed: boolean): TraceBatchTiming {
      const now = performance.now();
      close(now);
      phaseStarted = now;
      const begin = held ?? now;
      return {
        projectId,
        events,
        accepted,
        waitMs: ms(begin - started),
        holdMs: ms((released ?? now) - begin),
        lockMs: ms(spent.lockMs),
        readMs: ms(spent.readMs),
        postgresMs: ms(spent.postgresMs),
        writeMs: ms(spent.writeMs),
        totalMs: ms(now - started),
        ...(failed ? { failedIn: phase } : {}),
        pool: poolStats(),
      };
    },
  };
}

type TraceTransaction = Parameters<
  Parameters<NonNullable<TraceEventIngestDb["transaction"]>>[0]
>[0];

type InsertedFact = {
  event: ParsedTraceEvent;
  row: NewTraceEvent;
};

type ToolCounter = {
  sourceId: string;
  toolId: string;
  calls: number;
  errors: number;
  totalDurationMs: number;
  firstUsedAt: Date;
  lastUsedAt: Date;
};

const ERROR_TYPES: ReadonlySet<string> = new Set(["invoke_error"]);
const TOOL_COMPLETION_TYPES: ReadonlySet<string> = new Set(["invoke_end", "invoke_error"]);
const EXPERIMENT_EVENT_PREFIX = "experiment_";
const FACTS_ERA_CLOCK_SKEW = sql`interval '5 minutes'`;
const EXPERIMENT_ATTRIBUTE_KEYS: Record<string, string> = {
  served_arm: "served.arm",
  served_outcome: "served.outcome",
  served_duration_ms: "served.duration_ms",
  served_hit_count: "served.hit_count",
  shadow_arm: "shadow.arm",
  shadow_outcome: "shadow.outcome",
  shadow_duration_ms: "shadow.duration_ms",
  shadow_hit_count: "shadow.hit_count",
  query: "query",
  result_ids: "result_ids",
  result_scores: "result_scores",
  attributed: "invocation.attributed",
  rank: "invocation.rank",
  age_ms: "invocation.age_ms",
  label: "outcome.label",
  score: "outcome.score",
};
const EXPERIMENT_AGREEMENT_ATTRIBUTE_KEYS: Record<string, string> = {
  top1: "top1",
  exactOrder: "exact_order",
  overlapCount: "overlap_count",
  jaccardAtK: "jaccard_at_k",
  k: "k",
};
const EXPERIMENT_EVENT_ATTRIBUTE_KEYS: Record<string, Record<string, string>> = {
  experiment_skip: {
    skipped_arm: "skip.arm",
    concurrency: "skip.concurrency",
    reason: "skip.reason",
  },
  experiment_fallback: {
    effective_arm: "fallback.effective_arm",
    reused_shadow: "fallback.reused_shadow",
  },
  experiment_drop: {
    reason: "drop.reason",
  },
  experiment_invocation: {
    effective_arm: "effective_arm",
    // The invoked tool's id and the caller's turn ordinal. The quality reads
    // probe `invocation.tool_id` to name the revealed target; without it an
    // attributed invocation only says where the served arm ranked something.
    tool_id: "invocation.tool_id",
    turn: "invocation.turn",
  },
};

/** Atomically persist runtime/OTLP ledger rows and direct-facts read models. */
export async function consolidateTraceEvents(
  projectId: string,
  events: ParsedTraceEvent[],
  db: TraceEventIngestDb,
  options: ConsolidateTraceEventsOptions = {},
): Promise<{ accepted: number }> {
  if (events.length === 0) return { accepted: 0 };
  // A NUL or half of a surrogate pair in one row's text makes Postgres refuse the whole batch.
  const storable = events.map(storableRow);
  const clock = traceBatchClock(projectId, events.length);

  const run = async (tx: TraceTransaction) => {
    clock.enter("lock");
    // With the events in ClickHouse alone, the turn build waits for this transaction by its lock,
    // and a batch with the same events waits for it too (`lockTraceEventWrites`). A plain db with
    // no transaction (a test's) has no `execute` and nothing to wait for.
    const raw = canExecute(tx);
    if (raw) await lockTraceEventWrites(raw, projectId, traceEventLockKeys(projectId, storable));
    clock.enter("read");
    const eligibleEvents = await withoutSupersededOtlpEvents(
      projectId,
      storable,
      tx,
      options.factsEraSupersede ?? true,
    );
    if (eligibleEvents.length === 0) return { accepted: 0 };

    const appendOnly = options.appendOnly === true;

    const byId = new Map<string, InsertedFact>();
    for (const event of eligibleEvents) {
      const id = deterministicEventId(projectId, event.clientEventId);
      if (!byId.has(id)) {
        byId.set(id, {
          event,
          row: toTraceRow(id, projectId, event),
        });
      }
    }

    // ClickHouse is the only store of the events and their hits (ADR-0025).
    const plan = await planTraceEventsInClickHouse(
      projectId,
      [...byId.values()].map(({ event, row }) => ({
        row: { ...row, projectId },
        hits: event.hits,
      })),
      { appendOnly, supersede: runtimeEventIds(eligibleEvents), db: tx },
    );
    clock.enter("postgres");
    const insertedIds = plan.stored;
    const inserted = [...byId.values()].filter(({ row }) => insertedIds.has(row.id));
    const insertedFacts = inserted.filter(({ event }) => event.ingestSource === "runtime");

    if (!appendOnly) await upsertSources(projectId, insertedFacts, tx, options.receivedAt);
    await upsertToolCounters(projectId, insertedFacts, tx, options.receivedAt);
    await upsertExperimentLogs(projectId, insertedFacts, appendOnly);
    if (
      !appendOnly &&
      options.intentGraphRuntimeStatus === true &&
      (await upsertRuntimeRankingStatus(projectId, insertedFacts, tx))
    ) {
      // A runtime starting or stopping to rank from a Cloud graph is what makes it live.
      await options.syncIntentGraphLive?.(projectId, tx);
    }
    // Last, inside the transaction: a failed ClickHouse write rolls the counters back. The stamp's
    // row in `trace_event_commits` tells a retry whether this transaction committed.
    clock.enter("write");
    if (plan.pending)
      await plan.write(raw ? await stampTraceEventWrite(raw, projectId) : new Date());

    return { accepted: insertedIds.size };
  };

  const timedRun = async (tx: TraceTransaction) => {
    const result = await run(tx);
    clock.enter("commit");
    return result;
  };

  // The experiment logs it wrote go to ClickHouse once the transaction commits (ADR-0025).
  const store = async (): Promise<{ accepted: number }> => {
    const { transaction, execute } = db;
    if (!transaction) return timedRun(db as TraceTransaction);
    // Before the transaction, on its own: the project's oldest commit row (`clickhouse-only.ts`).
    if (execute) await anchorTraceEventCommits({ execute: execute.bind(db) }, projectId);
    const inTransaction = async (): Promise<{ accepted: number }> => {
      const result = (await transaction.call(db, timedRun)) as { accepted: number };
      clock.enter("after");
      return result;
    };
    return execute
      ? withClickHouseWrites({ execute: execute.bind(db) }, inTransaction)
      : inTransaction();
  };

  const report = options.onTiming ?? logTraceBatch;
  let result: { accepted: number };
  try {
    result = await store();
  } catch (error) {
    report(clock.timing(0, true));
    throw error;
  }
  report(clock.timing(result.accepted, false));
  return result;
}

/** What a batch locks of its events: their ids, and the `event_id`s by which an SDK event replaces. */
export function traceEventLockKeys(
  projectId: string,
  events: readonly ParsedTraceEvent[],
): string[] {
  return events.flatMap((event) => [
    `id:${deterministicEventId(projectId, event.clientEventId)}`,
    ...(event.eventId ? [`event:${event.eventId}`] : []),
  ]);
}

/** The `event_id`s of the SDK's events: the OTLP events with one of them are replaced. */
function runtimeEventIds(events: ParsedTraceEvent[]): string[] {
  return distinctStrings(
    events.filter((event) => event.ingestSource === "runtime").map((event) => event.eventId),
  );
}

/**
 * The OTLP rows the SDK never publishes, so its facts era supersedes none of them:
 * - `otlp_model_call` (`otlp/derive-model-calls.ts`): Agent health's model round trips;
 * - `agent_run` (`otlp/derive-agent-runs.ts`): a run with no tool call is known by this row
 *   alone. The turn build gives a run whose calls the SDK did report to the SDK's turn
 *   (`ledger/turns/run-traces.ts`), so no run is counted twice.
 */
const OTLP_ONLY_TYPES: ReadonlySet<string> = new Set(["otlp_model_call", AGENT_RUN_EVENT_TYPE]);

/** The events without the OTLP rows that a fact of the SDK replaces. Every write goes through it. */
export async function withoutSupersededOtlpEvents(
  projectId: string,
  events: ParsedTraceEvent[],
  db: Pick<TraceTransaction, "select">,
  factsEraSupersede = true,
): Promise<ParsedTraceEvent[]> {
  const otlp = events.filter((event) => event.ingestSource === "otlp");
  if (otlp.length === 0) return events;

  const sourceIds = distinctStrings(otlp.map((event) => event.sourceId));
  const eventIds = distinctStrings(otlp.map((event) => event.eventId));
  const [sources, overlaps] = await Promise.all([
    sourceIds.length === 0 || !factsEraSupersede
      ? []
      : db
          .select({
            sourceId: runtimeEventSources.sourceId,
            factsStartedAt: runtimeEventSources.factsStartedAt,
          })
          .from(runtimeEventSources)
          .where(
            and(
              eq(runtimeEventSources.projectId, projectId),
              inArray(runtimeEventSources.sourceId, sourceIds),
            ),
          ),
    eventIds.length === 0
      ? []
      : storedRuntimeEventIds(projectId, eventIds).then((ids) =>
          [...ids].map((eventId) => ({ eventId })),
        ),
  ]);
  const factsStartedAt = new Map(sources.map((source) => [source.sourceId, source.factsStartedAt]));
  const directEventIds = new Set(overlaps.map(({ eventId }) => eventId));

  return events.filter((event) => {
    if (event.ingestSource !== "otlp") return true;
    if (event.eventId && directEventIds.has(event.eventId)) return false;
    if (OTLP_ONLY_TYPES.has(event.type)) return true;
    const boundary = event.sourceId ? factsStartedAt.get(event.sourceId) : undefined;
    return !boundary || event.occurredAt < boundary;
  });
}

async function upsertSources(
  projectId: string,
  facts: InsertedFact[],
  db: TraceTransaction,
  receivedAt: Date | undefined,
): Promise<void> {
  const earliestBySource = new Map<string, Date>();
  for (const { event } of facts) {
    if (!event.sourceId) continue;
    const prior = earliestBySource.get(event.sourceId);
    if (!prior || event.occurredAt < prior) {
      earliestBySource.set(event.sourceId, event.occurredAt);
    }
  }
  if (earliestBySource.size === 0) return;
  await db
    .insert(runtimeEventSources)
    .values(
      [...earliestBySource].map(([sourceId, factsStartedAt]) => ({
        projectId,
        sourceId,
        factsStartedAt: boundedFactTimestamp(factsStartedAt, receivedAt),
      })),
    )
    .onConflictDoUpdate({
      target: [runtimeEventSources.projectId, runtimeEventSources.sourceId],
      set: {
        factsStartedAt: sql`coalesce(${runtimeEventSources.factsStartedAt}, excluded.facts_started_at)`,
        lastSeenAt: sql`current_timestamp`,
      },
    });
}

async function upsertToolCounters(
  projectId: string,
  facts: InsertedFact[],
  db: TraceTransaction,
  receivedAt: Date | undefined,
): Promise<void> {
  const counters = new Map<string, ToolCounter>();
  for (const { event } of facts) {
    if (!event.sourceId || !event.toolId || !TOOL_COMPLETION_TYPES.has(event.type)) {
      continue;
    }
    const key = `${event.sourceId}\u0000${event.toolId}`;
    const counter = counters.get(key) ?? newToolCounter(event);
    counter.calls += 1;
    counter.errors += ERROR_TYPES.has(event.type) ? 1 : 0;
    counter.totalDurationMs += event.tookMs ?? 0;
    if (event.occurredAt < counter.firstUsedAt) {
      counter.firstUsedAt = event.occurredAt;
    }
    if (event.occurredAt > counter.lastUsedAt) {
      counter.lastUsedAt = event.occurredAt;
    }
    counters.set(key, counter);
  }
  if (counters.size === 0) return;
  await db
    .insert(toolUsageCounters)
    .values(
      [...counters.values()].map((counter) => ({
        projectId,
        ...counter,
        firstUsedAt: boundedFactTimestamp(counter.firstUsedAt, receivedAt),
        lastUsedAt: boundedFactTimestamp(counter.lastUsedAt, receivedAt),
      })),
    )
    .onConflictDoUpdate({
      target: [toolUsageCounters.projectId, toolUsageCounters.sourceId, toolUsageCounters.toolId],
      set: {
        calls: sql`${toolUsageCounters.calls} + excluded.calls`,
        errors: sql`${toolUsageCounters.errors} + excluded.errors`,
        totalDurationMs: sql`${toolUsageCounters.totalDurationMs} + excluded.total_duration_ms`,
        firstUsedAt: sql`least(${toolUsageCounters.firstUsedAt}, excluded.first_used_at)`,
        lastUsedAt: sql`greatest(${toolUsageCounters.lastUsedAt}, excluded.last_used_at)`,
      },
    });
}

async function upsertExperimentLogs(
  projectId: string,
  facts: InsertedFact[],
  appendOnly = false,
): Promise<void> {
  const rows = facts
    .map(({ event }) => toExperimentLog(projectId, event))
    .filter((row): row is NewOtelLog => row !== null);
  return upsertExperimentLogsInClickHouse(projectId, rows, appendOnly);
}

const LOGS = { ...logsReader, table: "logs" } as const;

/** A stored log's attributes as Postgres held them; a row written before `attributes_json` has its Map. */
function storedAttributes(row: BuiltRow): Record<string, unknown> {
  const json = typeof row.attributes_json === "string" ? row.attributes_json : "";
  return json ? (JSON.parse(json) as Record<string, unknown>) : { ...(row.attributes as object) };
}

/**
 * The experiment logs, merged into the rows ClickHouse holds (their only store). The same
 * deterministic id may already hold the richer OTLP-exported log row (per-item `ratel.experiment.*`
 * attributes the calibration drill-down renders). An append-only batch writes the logs ClickHouse
 * does not hold yet. Otherwise the runtime wins the fields it projects, a field it lacks keeps the
 * stored value, and the attributes merge key by key. A log whose day or trace moved is deleted
 * under its old key. A failed ClickHouse read or write throws.
 */
async function upsertExperimentLogsInClickHouse(
  projectId: string,
  rows: NewOtelLog[],
  appendOnly: boolean,
): Promise<void> {
  if (rows.length === 0) return;
  const ids = rows.map((row) => row.id);
  const version = writeVersion();
  const receivedAt = new Date();
  const built = (row: NewOtelLog) => buildLogRow({ ...row, projectId }, version, receivedAt);
  if (appendOnly) {
    const stored = await withOnlyRetries("logs", projectId, ids.length, (client) =>
      storedClickHouseKeys(client, "logs", logsReader.keyExpr, projectId, ids),
    );
    const fresh = rows.filter((row) => !stored.has(row.id)).map(built);
    await writeClickHouseRows(null, LOGS, projectId, fresh);
    return;
  }
  const stored = await withOnlyRetries("logs", projectId, ids.length, (client) =>
    storedClickHouseRows(client, "logs", logsReader.keyExpr, projectId, ids),
  );
  const merged = rows.map((row): BuiltRow => {
    const next = built(row);
    const old = stored.get(row.id);
    if (!old) return next;
    const storedAttrs = JSON.parse(String(old.experiment_attrs ?? "{}")) as Record<string, unknown>;
    return {
      ...old,
      event_name: next.event_name,
      event_id: next.event_id,
      source_id: next.source_id ?? old.source_id ?? null,
      ingest_source: "runtime",
      occurred_at: next.occurred_at,
      trace_id: next.trace_id || old.trace_id,
      span_id: next.span_id ?? old.span_id ?? null,
      experiment_name: next.experiment_name ?? old.experiment_name ?? null,
      experiment_arm: next.experiment_arm ?? old.experiment_arm ?? null,
      experiment_role: next.experiment_role ?? old.experiment_role ?? null,
      experiment_selection_id: next.experiment_selection_id ?? old.experiment_selection_id ?? null,
      experiment_attrs: pgJsonText({ ...storedAttrs, ...(row.experimentAttrs ?? {}) }),
      attributes: {
        ...(old.attributes as Record<string, string>),
        ...(next.attributes as Record<string, string>),
      },
      attributes_json: pgJsonText({
        ...storedAttributes(old),
        ...row.attributes,
      }),
      version,
      is_deleted: 0,
      _key: row.id,
    };
  });
  await writeClickHouseRows(null, LOGS, projectId, merged, { moved: true });
}

/**
 * Keep one current adaptive-ranking status row per runtime source from the
 * `usage_ranking_status` events in this batch. Latest by event time wins,
 * within the batch and against what is stored, so an older event that arrives
 * late never overwrites a newer state. Driven only by rows actually inserted,
 * so a replayed batch is a no-op here too.
 */
async function upsertRuntimeRankingStatus(
  projectId: string,
  facts: InsertedFact[],
  db: TraceTransaction,
): Promise<boolean> {
  const latest = new Map<string, NewIntentGraphRuntimeStatusRow>();
  for (const { event } of facts) {
    if (event.type !== "usage_ranking_status" || !event.sourceId) continue;
    const p = event.payload;
    const row: NewIntentGraphRuntimeStatusRow = {
      projectId,
      sourceId: event.sourceId,
      status: String(p.status),
      reason: String(p.reason),
      rev: typeof p.rev === "number" ? p.rev : null,
      graphKey: typeof p.graph_key === "string" ? p.graph_key : null,
      learn: p.learn !== false,
      model: typeof p.model === "string" ? p.model : null,
      observedAt: event.occurredAt,
    };
    // A runtime adopting a newer graph disables and re-enables within the same
    // millisecond: on a tie the later event in the batch is the current state.
    const prior = latest.get(row.sourceId);
    if (!prior || prior.observedAt <= row.observedAt) latest.set(row.sourceId, row);
  }
  if (latest.size === 0) return false;
  await db
    .insert(intentGraphRuntimeStatus)
    .values([...latest.values()])
    .onConflictDoUpdate({
      target: [intentGraphRuntimeStatus.projectId, intentGraphRuntimeStatus.sourceId],
      set: {
        status: sql`excluded.status`,
        reason: sql`excluded.reason`,
        rev: sql`excluded.rev`,
        // A disable report names no graph; keep the one the runtime stopped
        // ranking from, so the graph's live state can be released per graph.
        graphKey: sql`coalesce(excluded.graph_key, ${intentGraphRuntimeStatus.graphKey})`,
        learn: sql`excluded.learn`,
        model: sql`excluded.model`,
        observedAt: sql`excluded.observed_at`,
      },
      // On a tie the later ingest wins, as within a batch: the disable and
      // re-enable of a runtime adopting a newer graph share a millisecond and
      // may straddle a flush, and the enable must land. A replayed report
      // never reaches here: its event id was already stored, so it is not in
      // `facts`.
      setWhere: sql`${intentGraphRuntimeStatus.observedAt} <= excluded.observed_at`,
    });
  return true;
}

function toTraceRow(id: string, projectId: string, event: ParsedTraceEvent): NewTraceEvent {
  return {
    id,
    projectId,
    type: event.type,
    schemaVersion: event.schemaVersion,
    sessionId: event.sessionId,
    occurredAt: event.occurredAt,
    ingestSource: event.ingestSource,
    clientEventId: event.clientEventId,
    eventId: event.eventId,
    sourceId: event.sourceId,
    invocationId: event.invocationId,
    traceId: event.traceId,
    spanId: event.spanId,
    turnId: event.turnId,
    toolId: event.toolId,
    skillId: event.skillId,
    query: event.query,
    origin: event.origin,
    tookMs: event.tookMs,
    errorMessage: event.errorMessage,
    topK: event.topK,
    hitCount: event.hitCount,
    server: event.server,
    searchId: event.searchId,
    correlationId: event.correlationId,
    catalogVersion: event.catalogVersion,
    harness: event.harness,
    environment: event.environment,
    endUserId: event.endUserId,
    inputTokens: event.inputTokens,
    outputTokens: event.outputTokens,
    costUsd: event.costUsd != null ? event.costUsd.toString() : null,
    payload: event.payload,
  };
}

function toExperimentLog(projectId: string, event: ParsedTraceEvent): NewOtelLog | null {
  if (!event.type.startsWith(EXPERIMENT_EVENT_PREFIX) || !event.eventId) {
    return null;
  }
  return {
    id: deterministicEventId(projectId, event.eventId),
    projectId,
    occurredAt: event.occurredAt,
    eventName: `ratel.experiment.${event.type.slice(EXPERIMENT_EVENT_PREFIX.length).replaceAll("_", ".")}`,
    eventId: event.eventId,
    sourceId: event.sourceId,
    ingestSource: "runtime",
    traceId: event.traceId,
    spanId: event.spanId,
    severityNumber: 0,
    serviceName: event.sourceId,
    scopeName: "ratel.runtime-events",
    body: null,
    experimentName: payloadText(event.payload, "experiment_id", "experiment", "name"),
    experimentArm: payloadText(event.payload, "arm"),
    experimentRole: payloadText(event.payload, "role"),
    experimentSelectionId: payloadText(event.payload, "selection_id"),
    experimentAttrs: experimentAttributes(event.type, event.payload),
    attributes: { "ratel.event.id": event.eventId },
    attrsTruncated: false,
  };
}

function newToolCounter(event: ParsedTraceEvent): ToolCounter {
  return {
    sourceId: event.sourceId!,
    toolId: event.toolId!,
    calls: 0,
    errors: 0,
    totalDurationMs: 0,
    firstUsedAt: event.occurredAt,
    lastUsedAt: event.occurredAt,
  };
}

function boundedFactTimestamp(occurredAt: Date, receivedAt: Date | undefined) {
  const now = receivedAt ? sql`${receivedAt.toISOString()}::timestamptz` : sql`current_timestamp`;
  return sql<Date>`least(greatest(${occurredAt}, ${now} - ${FACTS_ERA_CLOCK_SKEW}), ${now})`;
}

function experimentAttributes(
  eventType: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const attributes = Object.fromEntries(
    Object.entries(EXPERIMENT_ATTRIBUTE_KEYS)
      .filter(([field]) => payload[field] !== undefined)
      .map(([field, suffix]) => [`ratel.experiment.${suffix}`, payload[field]]),
  );
  const agreement = payload.agreement;
  if (agreement && typeof agreement === "object" && !Array.isArray(agreement)) {
    for (const [field, suffix] of Object.entries(EXPERIMENT_AGREEMENT_ATTRIBUTE_KEYS)) {
      const value = (agreement as Record<string, unknown>)[field];
      if (value !== undefined) {
        attributes[`ratel.experiment.agreement.${suffix}`] = value;
      }
    }
  }
  for (const [field, suffix] of Object.entries(EXPERIMENT_EVENT_ATTRIBUTE_KEYS[eventType] ?? {})) {
    const value = payload[field];
    if (value !== undefined) {
      attributes[`ratel.experiment.${suffix}`] = value;
    }
  }
  return attributes;
}

function payloadText(payload: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

/** The transaction's raw `execute`, when it has one. */
function canExecute(
  tx: TraceTransaction,
): { execute: (query: ReturnType<typeof sql>) => Promise<unknown> } | null {
  const candidate = tx as unknown as { execute?: unknown };
  return typeof candidate.execute === "function"
    ? (tx as unknown as { execute: (query: ReturnType<typeof sql>) => Promise<unknown> })
    : null;
}

function distinctStrings(values: Array<string | null>): string[] {
  return [...new Set(values.filter((value): value is string => value !== null))];
}
