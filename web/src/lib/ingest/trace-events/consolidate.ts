import { and, eq, inArray, sql } from "drizzle-orm";
import { buildLogRow, logsReader } from "@/lib/ingest/otlp/clickhouse-write";
import { type NewOtelLog, otelLogs } from "@/lib/ingest/otlp/schema";
import { runtimeEventSources } from "@/lib/ingest/runtime-events/schema";
import {
  eventWriteStamp,
  lockTraceEventWrites,
  planTraceEventsInClickHouse,
  storedRuntimeEventIds,
} from "@/lib/ingest/trace-events/clickhouse-only";
import { writeTraceEventsToClickHouse } from "@/lib/ingest/trace-events/clickhouse-write";
import { deterministicEventId, type ParsedTraceEvent } from "@/lib/ingest/trace-events/parse";
import {
  intentGraphRuntimeStatus,
  type NewIntentGraphRuntimeStatusRow,
  type NewTraceEvent,
  type NewTraceEventHit,
  toolUsageCounters,
  traceEventHits,
  traceEvents,
} from "@/lib/ingest/trace-events/schema";
import {
  type BuiltRow,
  clickHouseOnly,
  pgJsonText,
  storedClickHouseKeys,
  storedClickHouseRows,
  withOnlyRetries,
  writeVersion,
} from "@/lib/platform/clickhouse/only";
import {
  withClickHouseWrites,
  writeClickHouse,
  writeClickHouseRows,
} from "@/lib/platform/clickhouse/write";
import type { getDb } from "@/lib/platform/db/client";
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
};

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
const PARENT_INSERT_CHUNK_SIZE = 500;
const HIT_INSERT_CHUNK_SIZE = 500;
const EXPERIMENT_INSERT_CHUNK_SIZE = 500;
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

  const run = async (tx: TraceTransaction) => {
    // With the events in ClickHouse alone, the turn build waits for this transaction by its lock.
    // A plain db with no transaction (a test's) has no `execute` and nothing to wait for.
    const raw = canExecute(tx);
    if (clickHouseOnly() && raw) await lockTraceEventWrites(raw);
    const eligibleEvents = await withoutSupersededOtlpEvents(
      projectId,
      storable,
      tx,
      options.factsEraSupersede ?? true,
    );
    if (eligibleEvents.length === 0) return { accepted: 0 };

    const appendOnly = options.appendOnly === true;
    // ClickHouse is the only store of the events and their hits (`telemetry.clickhouse.only`).
    const only = clickHouseOnly();
    if (!appendOnly && !only) await deleteSupersededOtlpOverlaps(projectId, eligibleEvents, tx);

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

    const plan = only
      ? await planTraceEventsInClickHouse(
          projectId,
          [...byId.values()].map(({ event, row }) => ({
            row: { ...row, projectId },
            hits: event.hits,
          })),
          { appendOnly, supersede: runtimeEventIds(eligibleEvents) },
        )
      : null;
    const insertedIds =
      plan?.stored ??
      (await insertParents(
        [...byId.values()].map(({ row }) => row),
        tx,
        appendOnly,
      ));
    const inserted = [...byId.values()].filter(({ row }) => insertedIds.has(row.id));
    const insertedFacts = inserted.filter(({ event }) => event.ingestSource === "runtime");

    if (!plan) {
      await insertHits(projectId, inserted, tx);
      // New and rewritten events, their hits and tool calls, to ClickHouse (ADR-0025).
      await writeTraceEventsToClickHouse(
        tx,
        projectId,
        inserted.map(({ row }) => ({ id: row.id, type: row.type, toolId: row.toolId ?? null })),
      );
    }
    if (!appendOnly) await upsertSources(projectId, insertedFacts, tx, options.receivedAt);
    await upsertToolCounters(projectId, insertedFacts, tx, options.receivedAt);
    await upsertExperimentLogs(projectId, insertedFacts, tx, appendOnly);
    if (
      !appendOnly &&
      options.intentGraphRuntimeStatus === true &&
      (await upsertRuntimeRankingStatus(projectId, insertedFacts, tx))
    ) {
      // A runtime starting or stopping to rank from a Cloud graph is what makes it live.
      await options.syncIntentGraphLive?.(projectId, tx);
    }
    // Last, inside the transaction: a failed ClickHouse write rolls the counters back.
    if (plan) await plan.write(raw ? await eventWriteStamp(raw) : new Date());

    return { accepted: insertedIds.size };
  };

  // The events, hits, tool calls and logs it wrote go to ClickHouse once the transaction commits (ADR-0025).
  const { transaction, execute } = db;
  if (!transaction) return run(db as TraceTransaction);
  const inTransaction = (): Promise<{ accepted: number }> =>
    transaction.call(db, run) as Promise<{ accepted: number }>;
  return execute
    ? withClickHouseWrites({ execute: execute.bind(db) }, inTransaction)
    : inTransaction();
}

/** The `event_id`s of the SDK's events: the OTLP events with one of them are replaced. */
function runtimeEventIds(events: ParsedTraceEvent[]): string[] {
  return distinctStrings(
    events.filter((event) => event.ingestSource === "runtime").map((event) => event.eventId),
  );
}

async function deleteSupersededOtlpOverlaps(
  projectId: string,
  events: ParsedTraceEvent[],
  db: TraceTransaction,
): Promise<void> {
  const eventIds = runtimeEventIds(events);
  if (eventIds.length === 0 || !db.delete) return;
  // clickhouse-only: with the setting on, consolidateTraceEvents deletes them in ClickHouse instead (planTraceEventsInClickHouse).
  const deleted = await db
    .delete(traceEvents)
    .where(
      and(
        eq(traceEvents.projectId, projectId),
        eq(traceEvents.ingestSource, "otlp"),
        inArray(traceEvents.eventId, eventIds),
      ),
    )
    .returning({ id: traceEvents.id, type: traceEvents.type, toolId: traceEvents.toolId });
  // The superseded events are deleted in ClickHouse too, with their hits and tool calls (ADR-0025).
  await writeTraceEventsToClickHouse(db, projectId, deleted);
}

/** `otlp_model_call` (`lib/otlp/derive-model-calls.ts`): Agent health's model round trips. */
const OTLP_MODEL_CALL_TYPE = "otlp_model_call";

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
      : clickHouseOnly()
        ? storedRuntimeEventIds(projectId, eventIds).then((ids) =>
            [...ids].map((eventId) => ({ eventId })),
          )
        : db
            .select({ eventId: traceEvents.eventId })
            .from(traceEvents)
            .where(
              and(
                eq(traceEvents.projectId, projectId),
                eq(traceEvents.ingestSource, "runtime"),
                inArray(traceEvents.eventId, eventIds),
              ),
            ),
  ]);
  const factsStartedAt = new Map(sources.map((source) => [source.sourceId, source.factsStartedAt]));
  const directEventIds = new Set(overlaps.map(({ eventId }) => eventId));

  return events.filter((event) => {
    if (event.ingestSource !== "otlp") return true;
    if (event.eventId && directEventIds.has(event.eventId)) return false;
    // The SDK never publishes model round trips, so its facts era supersedes none.
    if (event.type === OTLP_MODEL_CALL_TYPE) return true;
    const boundary = event.sourceId ? factsStartedAt.get(event.sourceId) : undefined;
    return !boundary || event.occurredAt < boundary;
  });
}

// clickhouse-write: the caller writes the events this inserts or rewrites (writeTraceEventsToClickHouse).
// clickhouse-only: with the setting on, consolidateTraceEvents stores the events in ClickHouse instead (planTraceEventsInClickHouse).
async function insertParents(
  rows: NewTraceEvent[],
  db: TraceTransaction,
  appendOnly = false,
): Promise<Set<string>> {
  const insertedIds = new Set<string>();
  const legacyOrOtlp = rows.filter((row) => row.ingestSource !== "runtime");
  const runtime = rows.filter((row) => row.ingestSource === "runtime");
  for (let offset = 0; offset < legacyOrOtlp.length; offset += PARENT_INSERT_CHUNK_SIZE) {
    const inserted = await db
      .insert(traceEvents)
      .values(legacyOrOtlp.slice(offset, offset + PARENT_INSERT_CHUNK_SIZE))
      .onConflictDoNothing()
      .returning({ id: traceEvents.id });
    for (const { id } of inserted) insertedIds.add(id);
  }
  for (let offset = 0; offset < runtime.length; offset += PARENT_INSERT_CHUNK_SIZE) {
    const chunk = runtime.slice(offset, offset + PARENT_INSERT_CHUNK_SIZE);
    if (appendOnly) {
      const added = await db
        .insert(traceEvents)
        .values(chunk)
        .onConflictDoNothing()
        .returning({ id: traceEvents.id });
      added.forEach(({ id }) => {
        insertedIds.add(id);
      });
      continue;
    }
    // clickhouse-write: the caller writes the events this inserts or rewrites.
    // clickhouse-only: never reached with the setting on (planTraceEventsInClickHouse).
    const inserted = await db
      .insert(traceEvents)
      .values(chunk)
      .onConflictDoUpdate({
        target: traceEvents.id,
        set: runtimeParentUpdate(),
        setWhere: sql`${traceEvents.ingestSource} is distinct from 'runtime'`,
      })
      .returning({ id: traceEvents.id });
    for (const { id } of inserted) insertedIds.add(id);
  }
  return insertedIds;
}

function runtimeParentUpdate() {
  return {
    type: sql`excluded.type`,
    schemaVersion: sql`excluded.schema_version`,
    sessionId: sql`excluded.session_id`,
    occurredAt: sql`excluded.occurred_at`,
    receivedAt: sql`current_timestamp`,
    ingestSource: "runtime",
    clientEventId: sql`excluded.client_event_id`,
    eventId: sql`excluded.event_id`,
    sourceId: sql`excluded.source_id`,
    invocationId: sql`excluded.invocation_id`,
    traceId: sql`excluded.trace_id`,
    spanId: sql`excluded.span_id`,
    turnId: sql`excluded.turn_id`,
    toolId: sql`excluded.tool_id`,
    skillId: sql`excluded.skill_id`,
    query: sql`excluded.query`,
    origin: sql`excluded.origin`,
    tookMs: sql`excluded.took_ms`,
    errorMessage: sql`excluded.error_message`,
    topK: sql`excluded.top_k`,
    hitCount: sql`excluded.hit_count`,
    server: sql`excluded.server`,
    searchId: sql`excluded.search_id`,
    correlationId: sql`excluded.correlation_id`,
    catalogVersion: sql`excluded.catalog_version`,
    harness: sql`excluded.harness`,
    environment: sql`excluded.environment`,
    endUserId: sql`excluded.end_user_id`,
    inputTokens: sql`excluded.input_tokens`,
    outputTokens: sql`excluded.output_tokens`,
    costUsd: sql`excluded.cost_usd`,
    payload: sql`excluded.payload`,
  };
}

async function insertHits(
  projectId: string,
  inserted: InsertedFact[],
  db: TraceTransaction,
): Promise<void> {
  const rows: NewTraceEventHit[] = inserted.flatMap(({ event, row }) =>
    event.hits.map((hit) => ({
      traceEventId: row.id,
      projectId,
      endUserId: row.endUserId,
      rank: hit.rank,
      targetType: hit.targetType,
      targetId: hit.targetId,
      score: hit.score,
    })),
  );
  for (let offset = 0; offset < rows.length; offset += HIT_INSERT_CHUNK_SIZE) {
    // clickhouse-write: the caller writes the hits of the events it stored (writeTraceEventsToClickHouse).
    // clickhouse-only: never reached with the setting on; the plan writes the hits (planTraceEventsInClickHouse).
    await db
      .insert(traceEventHits)
      .values(rows.slice(offset, offset + HIT_INSERT_CHUNK_SIZE))
      .onConflictDoNothing();
  }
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
  db: TraceTransaction,
  appendOnly = false,
): Promise<void> {
  const rows = facts
    .map(({ event }) => toExperimentLog(projectId, event))
    .filter((row): row is NewOtelLog => row !== null);
  // ClickHouse is the only store (`telemetry.clickhouse.only`): no Postgres row.
  if (clickHouseOnly()) return upsertExperimentLogsInClickHouse(projectId, rows, appendOnly);
  for (let offset = 0; offset < rows.length; offset += EXPERIMENT_INSERT_CHUNK_SIZE) {
    // Merge, don't replace: the same deterministic id may already hold the
    // richer OTLP-exported log row (e.g. per-item ratel.experiment.* attrs the
    // calibration drill-down renders). Runtime wins the fields it projects;
    // keys and correlations it does not carry are preserved. An append-only
    // batch adds its rows and leaves a stored one alone.
    const chunk = rows.slice(offset, offset + EXPERIMENT_INSERT_CHUNK_SIZE);
    // The new and the merged rows, to ClickHouse (ADR-0025).
    const written = chunk.map((row) => ({ projectId, key: row.id }));
    if (appendOnly) {
      await db.insert(otelLogs).values(chunk).onConflictDoNothing();
      await writeClickHouse(db, logsReader, written);
      continue;
    }
    await db
      .insert(otelLogs)
      .values(chunk)
      .onConflictDoUpdate({
        target: otelLogs.id,
        set: {
          eventName: sql`excluded.event_name`,
          eventId: sql`excluded.event_id`,
          sourceId: sql`coalesce(excluded.source_id, ${otelLogs.sourceId})`,
          ingestSource: "runtime",
          occurredAt: sql`excluded.occurred_at`,
          traceId: sql`coalesce(excluded.trace_id, ${otelLogs.traceId})`,
          spanId: sql`coalesce(excluded.span_id, ${otelLogs.spanId})`,
          experimentName: sql`coalesce(excluded.experiment_name, ${otelLogs.experimentName})`,
          experimentArm: sql`coalesce(excluded.experiment_arm, ${otelLogs.experimentArm})`,
          experimentRole: sql`coalesce(excluded.experiment_role, ${otelLogs.experimentRole})`,
          experimentSelectionId: sql`coalesce(excluded.experiment_selection_id, ${otelLogs.experimentSelectionId})`,
          experimentAttrs: sql`${otelLogs.experimentAttrs} || excluded.experiment_attrs`,
          attributes: sql`${otelLogs.attributes} || excluded.attributes`,
        },
      });
    await writeClickHouse(db, logsReader, written);
  }
}

const LOGS = { ...logsReader, table: "logs" } as const;

/** A stored log's attributes as Postgres held them; a row written before `attributes_json` has its Map. */
function storedAttributes(row: BuiltRow): Record<string, unknown> {
  const json = typeof row.attributes_json === "string" ? row.attributes_json : "";
  return json ? (JSON.parse(json) as Record<string, unknown>) : { ...(row.attributes as object) };
}

/**
 * `upsertExperimentLogs` with ClickHouse as the only store: the same merge as the Postgres upsert,
 * on the row ClickHouse holds. An append-only batch writes the logs ClickHouse does not hold yet.
 * Otherwise the runtime wins the fields it projects, a field it lacks keeps the stored value, and
 * the attributes merge key by key (`||`). A log whose day or trace moved is deleted under its old
 * key. A failed ClickHouse read or write throws.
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
