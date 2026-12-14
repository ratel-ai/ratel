import {
  and,
  eq,
  getTableColumns,
  gte,
  inArray,
  isNull,
  lt,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { CategorySplits, ToolsByName } from "@/lib/ingest/categorize";
import type { ContextSource } from "@/lib/ingest/context";
import { storedSpanIds, tracesWithModelCalls } from "@/lib/ingest/otlp/clickhouse-reads";
import {
  buildLogRow,
  buildSpanRow,
  logsReader,
  modelCallsReader,
  spansReader,
} from "@/lib/ingest/otlp/clickhouse-write";
import {
  eventMetrics,
  events,
  type NewEvent,
  type NewEventMetric,
  type NewOtelLog,
  type NewOtelSpan,
  otelLogs,
  otelSpans,
} from "@/lib/ingest/otlp/schema";
import { upsertRuntimeCatalogEntries } from "@/lib/ingest/runtime-catalog/queries";
import type { NewRuntimeCatalogEntry } from "@/lib/ingest/runtime-catalog/schema";
import {
  clickHouseOnly,
  onlyReadClient,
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
import { getDb } from "@/lib/platform/db/client";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import { getLogger } from "@/lib/platform/logger";
import { storableRow } from "@/lib/platform/storable";
import { reportServerException } from "@/lib/platform/telemetry";
import { NON_ROUND_TRIP_OPERATIONS } from "./constants";

/**
 * The event, span and log writes, and the derived-metric reads the overview and the MCP cost
 * tools take (owned fragment of the upstream queries hub, ADR-0004).
 */

/** A raw event paired with the metrics derived from it: the unit of ingest. */
export type EventWithMetric = {
  event: NewEvent;
  /** Everything but the FK/id/project, which this helper fills after insert. */
  metric: Omit<NewEventMetric, "id" | "eventId" | "projectId">;
};

export type EventsDb = Pick<
  ReturnType<typeof getDb>,
  "insert" | "select" | "transaction" | "execute"
>;

/** A statement takes 65,535 parameters, and an export up to 5,000 calls of 15 columns. */
const EVENT_INSERT_CHUNK_SIZE = 500;

/** A per-source token map for one aggregate bucket. */
export type SourceSums = Record<ContextSource, number>;

/** One UTC day of `event_metrics`, the shape the dashboard model folds. */
export type DailyAggregateRow = {
  day: string;
  /** Input tokens per source (from event_metrics.tokens_by_category). */
  spend: SourceSums;
  /** History cached/uncached + tools used/unused, summed for the day. */
  splits: CategorySplits;
  outputTokens: number;
  latencyMs: number;
  costUsd: number;
  /**
   * Without `accurate`, the model-call count (the legacy reading). With it, the
   * distinct runs: OTLP traces, plus each trace-less SDK event as its own run.
   */
  runs: number;
} & Partial<AccurateDayFigures>;

/** The figures `accurate` adds to a {@link DailyAggregateRow} (get_cost_by_day). */
export type AccurateDayFigures = {
  /** The model calls (event_metrics rows). */
  modelCalls: number;
  /** Model calls that reported tokens and stored no cost: their model has no price. */
  unpricedCalls: number;
  /** Model calls that reported no input and no output tokens (an aborted call): never priced. */
  tokenlessCalls: number;
  /** `costUsd` leaves out the calls above: the true spend is at least `costUsd`. */
  isLowerBound: boolean;
};

/** Options for {@link getDailyAggregates}. */
export type DailyAggregateOptions = {
  /** Count distinct runs in `runs` and add {@link AccurateDayFigures} (get_cost_by_day). */
  accurate?: boolean;
};

/**
 * Store a batch of agent events and their derived metrics. Raw events go into
 * `events` with `ON CONFLICT (project_id, dedupe_hash) DO NOTHING` so SDK retries are
 * idempotent; one `event_metrics` row per freshly inserted event, in one transaction. An event of
 * the batch that is already stored without its metrics (a crash between the two inserts, before they
 * were one transaction) gets them now. Returns the number of newly stored events.
 */
export async function insertEventsWithMetrics(
  projectId: string,
  rows: EventWithMetric[],
  db: EventsDb = getDb(),
): Promise<number> {
  if (rows.length === 0) return 0;

  // Collapse duplicate events within the batch (same dedupe hash) up front so the
  // insert values are already unique: one metric row per stored event. Ingest always
  // sets a hash; the null guard only satisfies the (nullable-for-legacy) column type.
  const byHash = new Map<string, EventWithMetric>();
  for (const r of rows) {
    const h = r.event.dedupeHash;
    if (h != null && !byHash.has(h)) byHash.set(h, r);
  }
  const unique = [...byHash.values()];

  // The stored calls go to ClickHouse once the transaction commits (ADR-0025).
  return withClickHouseWrites(db, () =>
    db.transaction(async (tx) => {
      let count = 0;
      for (let offset = 0; offset < unique.length; offset += EVENT_INSERT_CHUNK_SIZE) {
        const part = unique.slice(offset, offset + EVENT_INSERT_CHUNK_SIZE);
        const inserted = await tx
          .insert(events)
          // A NUL or half of a surrogate pair that the client sent makes Postgres refuse the chunk.
          .values(part.map((r) => storableRow(r.event)))
          .onConflictDoNothing({ target: [events.projectId, events.dedupeHash] })
          .returning({ id: events.id, dedupeHash: events.dedupeHash });
        const stored = new Set(inserted.map((e) => e.dedupeHash));
        const bare = await eventsWithoutMetrics(
          projectId,
          part.flatMap(({ event: { dedupeHash } }) =>
            dedupeHash != null && !stored.has(dedupeHash) ? [dedupeHash] : [],
          ),
          tx,
        );

        const metricRows: NewEventMetric[] = [];
        for (const e of [...inserted, ...bare]) {
          const r = e.dedupeHash != null ? byHash.get(e.dedupeHash) : undefined;
          if (r) metricRows.push({ ...r.metric, eventId: e.id, projectId });
        }
        if (metricRows.length > 0) {
          await tx
            .insert(eventMetrics)
            .values(metricRows)
            .onConflictDoNothing({ target: eventMetrics.eventId });
        }
        // The stored calls and the late metric rows, to ClickHouse (ADR-0025).
        await writeClickHouse(
          tx,
          modelCallsReader,
          [...inserted, ...bare].map((e) => ({ projectId, key: e.id })),
        );
        count += inserted.length;
      }
      return count;
    }),
  );
}

async function eventsWithoutMetrics(
  projectId: string,
  hashes: string[],
  db: Pick<EventsDb, "select">,
): Promise<{ id: string; dedupeHash: string | null }[]> {
  if (hashes.length === 0) return [];
  return db
    .select({ id: events.id, dedupeHash: events.dedupeHash })
    .from(events)
    .leftJoin(eventMetrics, eq(eventMetrics.eventId, events.id))
    .where(
      and(
        eq(events.projectId, projectId),
        inArray(events.dedupeHash, hashes),
        isNull(eventMetrics.id),
      ),
    );
}

export type EventPresenceDb = Pick<ReturnType<typeof getDb>, "select">;

/** Whether the project has stored at least one event: the first question a reader asks of it. */
export async function hasProjectIngestedEvents(
  projectId: string,
  db: EventPresenceDb = getDb(),
): Promise<boolean> {
  const rows = await db
    .select({ id: events.id })
    .from(events)
    .where(eq(events.projectId, projectId))
    .limit(1);
  return rows.length > 0;
}

/**
 * Per-day token/cost/latency aggregates for a project since `since`, grouped by
 * UTC day. Reads the derived `event_metrics` table (not raw events): the day is
 * the run's *event* time — occurred_at, falling back to received_at — denormalized
 * into `event_time`, so buffered flushes and backfills land on the day they
 * happened. Per-source sums are pulled from the two JSONB maps
 * (tokens_by_category / splits) and cast to float8 so they round-trip as JS
 * numbers. Uses event_metrics_project_time_idx. An optional `until` (exclusive)
 * caps the window's top end for past ranges.
 *
 * With `accurate`, `runs` counts distinct runs (joined to `events` for the trace
 * id), and the {@link AccurateDayFigures} join each day. A run that crosses
 * midnight counts on each of its days.
 */
export async function getDailyAggregates(
  projectId: string,
  since: Date,
  until?: Date,
  db: EventPresenceDb = getDb(),
  options: DailyAggregateOptions = {},
): Promise<DailyAggregateRow[]> {
  const eventTime = eventMetrics.eventTime;
  const day = sql<string>`to_char(date_trunc('day', ${eventTime}), 'YYYY-MM-DD')`;
  const sumSrc = (col: AnyPgColumn, k: string) =>
    sql<number>`coalesce(sum((${col} ->> ${k})::numeric), 0)::float8`;
  const tokenless = sql`coalesce(${eventMetrics.inputTokens}, 0) = 0 and coalesce(${eventMetrics.outputTokens}, 0) = 0`;

  const query = db
    .select({
      day,
      spend_skills: sumSrc(eventMetrics.tokensByCategory, "skills"),
      spend_tools: sumSrc(eventMetrics.tokensByCategory, "tools"),
      spend_history: sumSrc(eventMetrics.tokensByCategory, "history"),
      spend_memory: sumSrc(eventMetrics.tokensByCategory, "memory"),
      spend_user_input: sumSrc(eventMetrics.tokensByCategory, "user_input"),
      // Absent on rows categorized before v5: coalesced to 0.
      spend_unattributed: sumSrc(eventMetrics.tokensByCategory, "unattributed"),
      history_cached: sumSrc(eventMetrics.splits, "history_cached"),
      history_uncached: sumSrc(eventMetrics.splits, "history_uncached"),
      tools_used: sumSrc(eventMetrics.splits, "tools_used"),
      tools_unused: sumSrc(eventMetrics.splits, "tools_unused"),
      outputTokens: sql<number>`coalesce(sum(${eventMetrics.outputTokens}), 0)::float8`,
      latencyMs: sql<number>`coalesce(sum(${eventMetrics.latencyMs}), 0)::float8`,
      costUsd: sql<number>`coalesce(sum(${eventMetrics.costUsd}), 0)::float8`,
      runs: options.accurate
        ? sql<number>`count(distinct coalesce(${events.traceId}, ${events.id}::text))::int`
        : sql<number>`count(*)::int`,
      modelCalls: sql<number>`count(*)::int`,
      unpricedCalls: sql<number>`(count(*) filter (where ${eventMetrics.costUsd} is null and not (${tokenless})))::int`,
      tokenlessCalls: sql<number>`(count(*) filter (where ${tokenless}))::int`,
    })
    .from(eventMetrics)
    .$dynamic();
  const joined = options.accurate
    ? query.innerJoin(events, eq(events.id, eventMetrics.eventId))
    : query;
  const rows = await joined
    .where(
      and(
        eq(eventMetrics.projectId, projectId),
        gte(eventTime, since),
        until ? lt(eventTime, until) : undefined,
      ),
    )
    .groupBy(day)
    .orderBy(day);

  return rows.map((r) => ({
    day: r.day,
    spend: {
      skills: r.spend_skills,
      tools: r.spend_tools,
      history: r.spend_history,
      memory: r.spend_memory,
      user_input: r.spend_user_input,
      unattributed: r.spend_unattributed,
    },
    splits: {
      history_cached: r.history_cached,
      history_uncached: r.history_uncached,
      tools_used: r.tools_used,
      tools_unused: r.tools_unused,
    },
    outputTokens: r.outputTokens,
    latencyMs: r.latencyMs,
    costUsd: r.costUsd,
    runs: r.runs,
    ...(options.accurate
      ? {
          modelCalls: r.modelCalls,
          unpricedCalls: r.unpricedCalls,
          tokenlessCalls: r.tokenlessCalls,
          isLowerBound: r.unpricedCalls > 0 || r.tokenlessCalls > 0,
        }
      : {}),
  }));
}

/** Cached and total input tokens over a window, for the prompt cache hit rate. */
export type PromptCacheTotals = { cachedTokens: number; inputTokens: number };

/**
 * The window's summed `cached_tokens` and `input_tokens` (RC-382). Reads
 * `events`, since `event_metrics` holds no cached count, over the same event
 * time (`coalesce(occurred_at, received_at)`, events_project_event_time_idx)
 * as {@link getDailyAggregates}. Unlike the history split, it counts every
 * cached token, a cached system prompt included.
 */
export async function getPromptCacheTotals(
  projectId: string,
  since: Date,
  until?: Date,
  db: BoundReadDb = getDb(),
): Promise<PromptCacheTotals> {
  const eventTime = sql`coalesce(${events.occurredAt}, ${events.receivedAt})`;
  const [row] = await db
    .select({
      cachedTokens: sql<number>`coalesce(sum(${events.cachedTokens}), 0)::float8`,
      inputTokens: sql<number>`coalesce(sum(${events.inputTokens}), 0)::float8`,
    })
    .from(events)
    .where(
      and(
        eq(events.projectId, projectId),
        gte(eventTime, since),
        until ? lt(eventTime, until) : undefined,
      ),
    );
  return { cachedTokens: row?.cachedTokens ?? 0, inputTokens: row?.inputTokens ?? 0 };
}

/** Every run's per-tool footprint in the window, one map per `event_metrics` row (the Tools tab folds them). */
export async function getToolMetrics(
  projectId: string,
  since: Date,
  until?: Date,
  db: EventPresenceDb = getDb(),
): Promise<ToolsByName[]> {
  const eventTime = eventMetrics.eventTime;
  const rows = await db
    .select({ toolsByName: eventMetrics.toolsByName })
    .from(eventMetrics)
    .where(
      and(
        eq(eventMetrics.projectId, projectId),
        gte(eventTime, since),
        until ? lt(eventTime, until) : undefined,
      ),
    );
  return rows.map((r) => r.toolsByName);
}

export type OtelSpansDb = Pick<ReturnType<typeof getDb>, "insert" | "transaction" | "execute">;

const OTEL_SPAN_INSERT_CHUNK_SIZE = 500;

/**
 * What a stored span with the same id gets. `ignore` (live OTLP ingest): it is
 * kept, so a retried export is a no-op. `update` (Agent health imports and their
 * reprocess): it takes every decoded column of the new row, so a mapper fix
 * reaches the spans already stored.
 */
export type OtelSpanConflict = "ignore" | "update";

/** The columns an import rewrite replaces: all but the key and the project. */
const OTEL_SPAN_REWRITE_SET = Object.fromEntries(
  Object.entries(getTableColumns(otelSpans))
    .filter(([key]) => key !== "id" && key !== "projectId" && key !== "receivedAt")
    // A rewrite without events, links or property values keeps the stored ones.
    .map(([key, column]) => [
      key,
      key === "events" || key === "links" || key === "properties"
        ? sql.raw(`coalesce(excluded."${column.name}", "otel_spans"."${column.name}")`)
        : sql.raw(`excluded."${column.name}"`),
    ]),
);

export interface InsertOtelSpansOptions {
  onConflict?: OtelSpanConflict;
  /** With `ignore`: also return how many new rows each trace got. */
  countByTrace?: boolean;
}

/**
 * Persist a bounded batch of mapped OTLP spans.
 *
 * Duplicate deterministic ids are collapsed before writing, and each statement
 * stays below the PostgreSQL parameter ceiling. `accepted` counts new rows only.
 * With `onConflict: "update"`, a rewritten row is counted in `updated` and gets a
 * new `received_at`, so the trace summary sweep recomputes its trace.
 */
export async function insertOtelSpans(
  projectId: string,
  rows: NewOtelSpan[],
  db: OtelSpansDb = getDb(),
  { onConflict = "ignore", countByTrace = false }: InsertOtelSpansOptions = {},
): Promise<{ accepted: number; updated?: number; acceptedByTrace?: Map<string, number> }> {
  if (rows.length === 0)
    return onConflict === "update" ? { accepted: 0, updated: 0 } : { accepted: 0 };

  const byId = new Map<string, NewOtelSpan>();
  for (const row of rows) {
    // A NUL or half of a surrogate pair in a span's text (a prompt cut in the middle of an emoji)
    // makes Postgres refuse the statement, and with it every span of the export.
    if (!byId.has(row.id)) byId.set(row.id, storableRow({ ...row, projectId }));
  }

  const uniqueRows = [...byId.values()];
  // ClickHouse is the only store (`telemetry.clickhouse.only`): no Postgres row.
  if (clickHouseOnly()) {
    return insertOtelSpansInClickHouse(projectId, uniqueRows, db, { onConflict, countByTrace });
  }
  // The stored spans go to ClickHouse once the transaction commits (ADR-0025).
  return withClickHouseWrites(db, () =>
    db.transaction(async (tx) => {
      let accepted = 0;
      let updated = 0;
      const acceptedByTrace = new Map<string, number>();
      for (let offset = 0; offset < uniqueRows.length; offset += OTEL_SPAN_INSERT_CHUNK_SIZE) {
        const insert = tx
          .insert(otelSpans)
          .values(uniqueRows.slice(offset, offset + OTEL_SPAN_INSERT_CHUNK_SIZE));
        if (onConflict === "ignore") {
          const inserted = await insert
            .onConflictDoNothing()
            .returning({ id: otelSpans.id, traceId: otelSpans.traceId });
          await writeClickHouse(
            tx,
            spansReader,
            inserted.map((row) => ({ projectId, key: row.id })),
          );
          accepted += inserted.length;
          for (const { traceId } of inserted) {
            acceptedByTrace.set(traceId, (acceptedByTrace.get(traceId) ?? 0) + 1);
          }
          continue;
        }
        const written = await insert
          .onConflictDoUpdate({
            target: otelSpans.id,
            set: { ...OTEL_SPAN_REWRITE_SET, receivedAt: sql`now()` },
            // A row of another project is never rewritten (ids are per project anyway).
            setWhere: sql`${otelSpans.projectId} = excluded."project_id"`,
          })
          // `xmax = 0` only on a row this statement inserted; an updated row has the updating transaction's id.
          .returning({ id: otelSpans.id, inserted: sql<boolean>`(xmax = 0)` });
        for (const row of written) {
          if (row.inserted) accepted += 1;
          else updated += 1;
        }
        // A rewritten span whose start moved is deleted under its old start too.
        await writeClickHouse(
          tx,
          spansReader,
          written.map((row) => ({ projectId, key: row.id })),
        );
      }
      if (onConflict === "update") return { accepted, updated };
      return countByTrace ? { accepted, acceptedByTrace } : { accepted };
    }),
  );
}

/**
 * `insertOtelSpans` with ClickHouse as the only store: the spans are built (`buildSpanRow`) and
 * written to `spans`, with the counts Postgres would give. `ignore`: a span ClickHouse already
 * holds is left as it is and not counted, as `on conflict do nothing`. `update`: a stored span is
 * written again with a new `received_at`, keeping its stored events, links and property values
 * when the new row has none, and is deleted under its old start when that moved. A failed
 * ClickHouse read or write throws, so the batch fails and is tried again.
 */
async function insertOtelSpansInClickHouse(
  projectId: string,
  rows: (NewOtelSpan & { projectId: string })[],
  db: OtelSpansDb,
  { onConflict, countByTrace }: { onConflict: OtelSpanConflict; countByTrace: boolean },
): Promise<{ accepted: number; updated?: number; acceptedByTrace?: Map<string, number> }> {
  const ids = rows.map((row) => row.id);
  const receivedAt = new Date();
  const version = writeVersion();
  if (onConflict === "ignore") {
    const stored = await withOnlyRetries("spans", projectId, ids.length, (client) =>
      storedClickHouseKeys(client, "spans", spansReader.keyExpr, projectId, ids),
    );
    const fresh = rows.filter((row) => !stored.has(row.id));
    await writeClickHouseRows(
      db,
      SPANS,
      projectId,
      fresh.map((row) => buildSpanRow(row, version, receivedAt)),
    );
    if (!countByTrace) return { accepted: fresh.length };
    const acceptedByTrace = new Map<string, number>();
    for (const { traceId } of fresh) {
      acceptedByTrace.set(traceId, (acceptedByTrace.get(traceId) ?? 0) + 1);
    }
    return { accepted: fresh.length, acceptedByTrace };
  }
  const stored = await withOnlyRetries("spans", projectId, ids.length, (client) =>
    storedClickHouseRows(client, "spans", spansReader.keyExpr, projectId, ids),
  );
  const built = rows.map((row) => {
    const old = stored.get(row.id);
    if (!old) return buildSpanRow(row, version, receivedAt);
    // A rewrite takes a new receipt time, and keeps the stored events, links and property values
    // when it has none (`OTEL_SPAN_REWRITE_SET`).
    const next = buildSpanRow({ ...row, receivedAt }, version, receivedAt);
    if (row.events == null) next.events = old.events ?? null;
    if (row.links == null) next.links = old.links ?? null;
    if (row.properties == null) next.properties = old.properties ?? {};
    return next;
  });
  await writeClickHouseRows(db, SPANS, projectId, built, { moved: true });
  return { accepted: rows.length - stored.size, updated: stored.size };
}

/** The `spans` and `logs` writers of the setting: the readers' keys and sorting keys. */
const SPANS = { ...spansReader, table: "spans" } as const;
const LOGS = { ...logsReader, table: "logs" } as const;

/** Which of these span rows are stored. Read on the refusal path only. */
export async function findStoredOtelSpans(
  projectId: string,
  spans: readonly { id: string }[],
  db: Pick<ReturnType<typeof getDb>, "select"> = getDb(),
): Promise<Set<string>> {
  if (spans.length === 0) return new Set();
  // ClickHouse is the only store of spans (`telemetry.clickhouse.only`).
  const client = await onlyReadClient();
  if (client)
    return storedSpanIds(
      client,
      projectId,
      spans.map(({ id }) => id),
    );
  const rows = await db
    .select({ id: otelSpans.id })
    .from(otelSpans)
    .where(
      and(
        eq(otelSpans.projectId, projectId),
        inArray(
          otelSpans.id,
          spans.map(({ id }) => id),
        ),
      ),
    );
  return new Set(rows.map(({ id }) => id));
}

export type OtelLogsDb = Pick<ReturnType<typeof getDb>, "insert" | "transaction" | "execute">;

const OTEL_LOG_INSERT_CHUNK_SIZE = 500;
const otelLogsLogger = getLogger("db/otel-logs");

/**
 * Idempotently persist a bounded batch of mapped OTLP log events, and the runtime catalog
 * definitions they carry. Duplicate deterministic ids are collapsed before writing, and each
 * statement stays below the PostgreSQL parameter ceiling. A failed catalog upsert is logged and
 * reported, or with `redelivers` (the caller stores the same batch again) thrown.
 */
export async function insertOtelLogs(
  projectId: string,
  rows: Array<NewOtelLog & { catalogDefinition?: Omit<NewRuntimeCatalogEntry, "projectId"> }>,
  db: OtelLogsDb = getDb(),
  { redelivers = false }: { redelivers?: boolean } = {},
): Promise<{ accepted: number }> {
  if (rows.length === 0) return { accepted: 0 };

  const byId = new Map<string, NewOtelLog>();
  const definitions = new Map<string, NewRuntimeCatalogEntry>();
  for (const row of rows) {
    const { catalogDefinition, ...logRow } = row;
    if (!byId.has(row.id)) byId.set(row.id, { ...logRow, projectId });
    if (catalogDefinition) {
      const key = `${catalogDefinition.kind}\0${catalogDefinition.entryId}`;
      const current = definitions.get(key);
      const seenAt = catalogDefinition.lastSeenAt?.getTime() ?? -Infinity;
      const currentSeenAt = current?.lastSeenAt?.getTime() ?? -Infinity;
      if (!current || seenAt > currentSeenAt) {
        definitions.set(key, { ...catalogDefinition, projectId });
      }
    }
  }

  const uniqueRows = [...byId.values()];
  const result = clickHouseOnly()
    ? await insertOtelLogsInClickHouse(projectId, uniqueRows, db)
    : await insertOtelLogsInPostgres(projectId, uniqueRows, db);

  if (definitions.size > 0) {
    try {
      await upsertRuntimeCatalogEntries([...definitions.values()], "events", db);
    } catch (error) {
      if (redelivers) throw error;
      otelLogsLogger.error(
        { err: error, project_id: projectId, definition_count: definitions.size },
        "runtime catalog upsert failed",
      );
      reportServerException(error, `project:${projectId}`, {
        component: "runtime_catalog_upsert",
        definition_count: definitions.size,
      });
    }
  }

  return result;
}

/** `insertOtelLogs`' write to Postgres; the stored logs go to ClickHouse after the commit (ADR-0025). */
function insertOtelLogsInPostgres(
  projectId: string,
  uniqueRows: NewOtelLog[],
  db: OtelLogsDb,
): Promise<{ accepted: number }> {
  return withClickHouseWrites(db, () =>
    db.transaction(async (tx) => {
      let accepted = 0;
      for (let offset = 0; offset < uniqueRows.length; offset += OTEL_LOG_INSERT_CHUNK_SIZE) {
        const inserted = await tx
          .insert(otelLogs)
          .values(uniqueRows.slice(offset, offset + OTEL_LOG_INSERT_CHUNK_SIZE))
          .onConflictDoNothing()
          .returning({ id: otelLogs.id });
        await writeClickHouse(
          tx,
          logsReader,
          inserted.map((row) => ({ projectId, key: row.id })),
        );
        accepted += inserted.length;
      }
      return { accepted };
    }),
  );
}

/**
 * `insertOtelLogs`' write with ClickHouse as the only store (`telemetry.clickhouse.only`): no
 * Postgres row; a log ClickHouse already holds is left as it is and not counted, as `on conflict
 * do nothing`. A failed ClickHouse read or write throws.
 */
async function insertOtelLogsInClickHouse(
  projectId: string,
  uniqueRows: NewOtelLog[],
  db: OtelLogsDb,
): Promise<{ accepted: number }> {
  const ids = uniqueRows.map((row) => row.id);
  const stored = await withOnlyRetries("logs", projectId, ids.length, (client) =>
    storedClickHouseKeys(client, "logs", logsReader.keyExpr, projectId, ids),
  );
  const fresh = uniqueRows.filter((row) => !stored.has(row.id));
  const receivedAt = new Date();
  const version = writeVersion();
  await writeClickHouseRows(
    db,
    LOGS,
    projectId,
    fresh.map((row) => buildLogRow({ ...row, projectId }, version, receivedAt)),
  );
  return { accepted: fresh.length };
}

/**
 * The subset of `traceIds` with a stored model-call span: an `llm_call` that is neither an
 * agent wrapper nor an embeddings or retrieval operation. Feeds the agent-span dedupe,
 * which must not count a wrapper's summed usage as one more call; uses
 * `otel_spans_project_trace_idx`.
 */
export async function findTracesWithModelCalls(
  projectId: string,
  traceIds: string[],
  db: Pick<ReturnType<typeof getDb>, "selectDistinct"> = getDb(),
): Promise<Set<string>> {
  if (traceIds.length === 0) return new Set();
  // ClickHouse is the only store of spans (`telemetry.clickhouse.only`).
  const client = await onlyReadClient();
  if (client) return tracesWithModelCalls(client, projectId, traceIds);
  const rows = await db
    .selectDistinct({ traceId: otelSpans.traceId })
    .from(otelSpans)
    .where(
      and(
        eq(otelSpans.projectId, projectId),
        inArray(otelSpans.traceId, traceIds),
        eq(otelSpans.spanClass, "llm_call"),
        or(
          isNull(otelSpans.operationName),
          notInArray(otelSpans.operationName, [...NON_ROUND_TRIP_OPERATIONS]),
        ),
      ),
    );
  return new Set(rows.map((row) => row.traceId));
}
