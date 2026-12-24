import type { ClickHouseClient } from "@clickhouse/client";
import { sql } from "drizzle-orm";
import { logsReader, modelCallsReader, spansReader } from "@/lib/ingest/otlp/clickhouse-write";
import { toOtelLogRows } from "@/lib/ingest/otlp/log-rows";
import { decodeLogExport, MAX_LOG_RECORDS } from "@/lib/ingest/otlp/logs-export";
import { decodeTraceExport, MAX_SPANS } from "@/lib/ingest/otlp/traces-export";
import type { Envelope } from "@/lib/ingest/queue/envelope";
import type { EnvelopeHandler } from "@/lib/ingest/queue/port/envelope-queue";
import { readOtlpExport } from "@/lib/ingest/queue/process";
import {
  toolCallsReader,
  traceEventHitsReader,
  traceEventsReader,
} from "@/lib/ingest/trace-events/clickhouse-write";
import { deterministicEventId, parseTraceEvents } from "@/lib/ingest/trace-events/parse";
import { MAX_BATCH_EVENTS, parseRuntimeEventsBody } from "@/lib/ingest/trace-events/route-handler";
import { traceTasksReader } from "@/lib/ledger/turns/clickhouse-write";
import { withOnlyRetries, writeVersion } from "@/lib/platform/clickhouse/only";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import {
  deleteClickHouseRows,
  executeAndWrite,
  type OnlyWriter,
  withClickHouseWrites,
  writeClickHouse,
} from "@/lib/platform/clickhouse/write";
import type { getDb } from "@/lib/platform/db/client";

/**
 * Envelopes that were accepted before, through processing again (a private tool publishes them to a
 * topic of their own). FILL stores what is missing and leaves what is there. REBUILD first removes what
 * the envelopes of the range made: the trace data in ClickHouse, the rest in Postgres.
 *
 * Outside `lib`, because it wires modules of every layer, as `ingest-consumer.ts` does.
 */
export type ReplayDb = Pick<ReturnType<typeof getDb>, "execute">;

/** What a range of envelopes stored, by the ids its rows have whichever parser made them. */
export interface ReplayRange {
  /** Per project. */
  traceIds: Map<string, Set<string>>;
  /** `<trace>/<span>` of every envelope that is replayed, those around the range too. */
  spans: Map<string, Set<string>>;
  logIds: Map<string, Set<string>>;
  eventIds: Map<string, Set<string>>;
  envelopeIds: Map<string, Set<string>>;
}

export function emptyRange(): ReplayRange {
  return {
    traceIds: new Map(),
    spans: new Map(),
    logIds: new Map(),
    eventIds: new Map(),
    envelopeIds: new Map(),
  };
}

function add(map: Map<string, Set<string>>, projectId: string, ids: Iterable<string>): void {
  const set = map.get(projectId) ?? new Set();
  for (const id of ids) set.add(id);
  map.set(projectId, set);
}

const spanKey = (traceId: string, spanId: string) => `${traceId}/${spanId}`;

/**
 * An envelope that does not decode stored nothing, and is left to the consumer. Of one around the range
 * (`isMargin`) only its spans count: they can be stored again.
 */
export function addToRange(range: ReplayRange, envelope: Envelope, isMargin = false): void {
  const { projectId } = envelope;
  if (envelope.signal === "traces") {
    const spans = spansOf(envelope);
    add(
      range.spans,
      projectId,
      spans.map((span) => spanKey(span.traceId, span.spanId)),
    );
    if (!isMargin) add(range.traceIds, projectId, traceIdsIn(spans));
  }
  if (isMargin) return;
  add(range.envelopeIds, projectId, [envelope.id]);
  switch (envelope.signal) {
    case "traces":
      return;
    case "logs": {
      const read = readOtlpExport(envelope, {
        decode: decodeLogExport,
        limit: `${MAX_LOG_RECORDS} log records`,
      });
      if (!read.ok) return;
      const { records } = read.decoded;
      const { rows } = toOtelLogRows(projectId, records, new Date(envelope.receivedAt));
      add(
        range.logIds,
        projectId,
        rows.flatMap((row) => (row.id ? [row.id] : [])),
      );
      return;
    }
    case "events": {
      const events = parseRuntimeEventsBody(envelope.body);
      if (!events || events.length > MAX_BATCH_EVENTS) return;
      add(
        range.eventIds,
        projectId,
        parseTraceEvents(events).valid.map((event) =>
          deterministicEventId(projectId, event.clientEventId),
        ),
      );
      return;
    }
  }
}

function spansOf(envelope: Envelope): { traceId: string; spanId: string }[] {
  if (envelope.signal !== "traces") return [];
  const read = readOtlpExport(envelope, { decode: decodeTraceExport, limit: `${MAX_SPANS} spans` });
  return read.ok ? read.decoded.spans : [];
}

const traceIdsIn = (spans: { traceId: string }[]) => [
  ...new Set(spans.map((span) => span.traceId).filter(Boolean)),
];

export function traceIdsOf(envelope: Envelope): string[] {
  return traceIdsIn(spansOf(envelope));
}

const CHUNK = 500;

/**
 * Takes the traces out of a REBUILD that have a stored span no replayed envelope holds: stored before
 * their organization was on a topic, or while this runs. Removing them would lose that span. They are
 * filled instead. Returns how many.
 */
export async function keepPartialTraces(_db: ReplayDb, range: ReplayRange): Promise<number> {
  let kept = 0;
  for (const [projectId, ids] of range.traceIds) {
    const held = range.spans.get(projectId) ?? new Set();
    for (const traceIds of chunks(new Set(ids))) {
      const rows = await withOnlyRetries("spans", projectId, traceIds.length, (client) =>
        chRows<{ trace_id: string; span_id: string }>(
          client,
          ch`SELECT trace_id, span_id FROM spans FINAL
            WHERE project_id = ${projectId} AND trace_id IN ${traceIds} AND is_deleted = 0`,
        ),
      );
      for (const row of rows) {
        if (held.has(spanKey(row.trace_id, row.span_id))) continue;
        if (ids.delete(row.trace_id)) kept += 1;
      }
    }
  }
  return kept;
}

/** A ClickHouse delete of rows by key, run once the Postgres statements of the removal are done. */
type ChDelete = { writer: OnlyWriter; projectId: string; keyExpr: string; keys: string[] };

/**
 * Run it with `keepPartialTraces` in one repeatable read (`rebuildRange`): a span that comes meanwhile is
 * not seen, and stays. Removes the range's rows and what was derived from them: spans and their calls, the events lifted from
 * spans, the trace's summary and turns, log records, runtime events and the raw captures. What a removed
 * runtime event had counted in `tool_usage_counters` is taken back, because storing it again counts it
 * again. Readings that jobs make over the whole window (intents, health) follow when those jobs run.
 *
 * The trace data is in ClickHouse alone (ADR-0025): it is read there first, the Postgres rows are
 * removed, and then the ClickHouse rows are deleted, still inside the caller's transaction. A
 * failed ClickHouse delete throws and the transaction rolls back, so a run again finds the same
 * rows. A crash between the ClickHouse deletes and the commit leaves the counters of the removed
 * runtime events as they were: the replay then counts those events a second time.
 */
export async function removeRange(db: ReplayDb, range: ReplayRange): Promise<void> {
  // ClickHouse (ADR-0025): the task lists of the traces, once all is removed.
  await withClickHouseWrites(db, async () => {
    const deletes: ChDelete[] = [];
    await removeRangeRows(db, range, deletes);
    const version = writeVersion();
    for (const { writer, projectId, keyExpr, keys } of deletes) {
      if (keys.length === 0) continue;
      await withOnlyRetries(writer.table, projectId, keys.length, (client: ClickHouseClient) =>
        deleteClickHouseRows(client, writer.table, projectId, keyExpr, keys, version),
      );
    }
  });
}

/** The trace's summaries in ClickHouse, by trace id. */
const TRACES: OnlyWriter = { table: "traces", keyExpr: "trace_id" };

/** An event, its hits and its tool call, deleted by the event's id. */
function eventDeletes(projectId: string, ids: string[]): ChDelete[] {
  return [
    { writer: traceEventsReader, projectId, keyExpr: "id", keys: ids },
    { writer: traceEventHitsReader, projectId, keyExpr: "trace_event_id", keys: ids },
    { writer: toolCallsReader, projectId, keyExpr: "id", keys: ids },
  ];
}

async function removeRangeRows(
  db: ReplayDb,
  range: ReplayRange,
  deletes: ChDelete[],
): Promise<void> {
  for (const [projectId, ids] of range.traceIds) {
    for (const traceIds of chunks(ids)) {
      const list = textArray(traceIds);
      // The traces' task lists, to ClickHouse.
      await writeClickHouse(
        db,
        traceTasksReader,
        traceIds.map((traceId) => ({ projectId, key: traceId })),
      );
      const lifted = await storedEvents(
        projectId,
        ch`trace_id IN ${traceIds} AND ingest_source = 'otlp'`,
        traceIds.length,
      );
      const liftedIds = lifted.map((event) => event.id);
      await removeTurnsOf(db, projectId, liftedIds);
      deletes.push(...eventDeletes(projectId, liftedIds));
      // The calls stay in Postgres, with their copy in ClickHouse.
      await executeAndWrite(
        db,
        modelCallsReader,
        sql`delete from events
          where project_id = ${projectId} and trace_id = any(${list})
          returning project_id, id::text as row_key`,
      );
      deletes.push(
        { writer: spansReader, projectId, keyExpr: "trace_id", keys: traceIds },
        { writer: TRACES, projectId, keyExpr: "trace_id", keys: traceIds },
      );
    }
  }
  for (const [projectId, ids] of range.logIds) {
    for (const logIds of chunks(ids)) {
      deletes.push({ writer: logsReader, projectId, keyExpr: "id", keys: logIds });
    }
  }
  for (const [projectId, ids] of range.eventIds) {
    for (const eventIds of chunks(ids)) {
      await removeRuntimeEvents(db, projectId, eventIds, deletes);
    }
  }
  for (const [projectId, ids] of range.envelopeIds) {
    for (const envelopeIds of chunks(ids)) {
      await db.execute(sql`
        delete from otlp_raw_exports
        where project_id = ${projectId} and id = any(${uuidArray(envelopeIds)})`);
    }
  }
}

type StoredEvent = {
  id: string;
  trace_id: string | null;
  source_id: string | null;
  tool_id: string | null;
  type: string;
  took_ms: number | string | null;
};

/** The project's live events in ClickHouse that match `where`. */
function storedEvents(
  projectId: string,
  where: ReturnType<typeof ch>,
  size: number,
): Promise<StoredEvent[]> {
  return withOnlyRetries("trace_events", projectId, size, (client) =>
    chRows<StoredEvent>(
      client,
      ch`SELECT id, trace_id, source_id, tool_id, type, took_ms FROM trace_events FINAL
        WHERE project_id = ${projectId} AND ${where} AND is_deleted = 0`,
    ),
  );
}

/** The turns made of these events: the ledger is in Postgres. */
async function removeTurnsOf(db: ReplayDb, projectId: string, eventIds: string[]): Promise<void> {
  if (eventIds.length === 0) return;
  await db.execute(sql`
    delete from trace_turns where project_id = ${projectId} and id in (
      select s.turn_id from trace_turn_steps s where s.trace_event_id = any(${uuidArray(eventIds)}))`);
}

async function removeRuntimeEvents(
  db: ReplayDb,
  projectId: string,
  eventIds: string[],
  deletes: ChDelete[],
): Promise<void> {
  const gone = await storedEvents(
    projectId,
    ch`id IN ${eventIds} AND ingest_source = 'runtime'`,
    eventIds.length,
  );
  if (gone.length === 0) return;
  // The task lists of the events' traces, to ClickHouse once all is removed.
  await writeClickHouse(
    db,
    traceTasksReader,
    [...new Set(gone.flatMap((event) => event.trace_id ?? []))].map((traceId) => ({
      projectId,
      key: traceId,
    })),
  );
  await removeTurnsOf(
    db,
    projectId,
    gone.map((event) => event.id),
  );
  // The types consolidation counts: a tool call's end, well or badly.
  const counted = new Map<
    string,
    { source: string; tool: string; calls: number; errors: number; took: number }
  >();
  for (const event of gone) {
    if (!event.source_id || !event.tool_id) continue;
    if (event.type !== "invoke_end" && event.type !== "invoke_error") continue;
    const key = `${event.source_id}\u0000${event.tool_id}`;
    const count = counted.get(key) ?? {
      source: event.source_id,
      tool: event.tool_id,
      calls: 0,
      errors: 0,
      took: 0,
    };
    count.calls += 1;
    if (event.type === "invoke_error") count.errors += 1;
    count.took += Number(event.took_ms ?? 0);
    counted.set(key, count);
  }
  if (counted.size > 0) {
    const values = sql.join(
      [...counted.values()].map(
        (n) =>
          sql`(${n.source}::text, ${n.tool}::text, ${n.calls}::int8, ${n.errors}::int8, ${n.took}::int8)`,
      ),
      sql`, `,
    );
    await db.execute(sql`
      update tool_usage_counters c set calls = greatest(0, c.calls - n.calls),
        errors = greatest(0, c.errors - n.errors),
        total_duration_ms = greatest(0, c.total_duration_ms - n.took)
      from (values ${values}) as n (source_id, tool_id, calls, errors, took)
      where c.project_id = ${projectId} and c.source_id = n.source_id and c.tool_id = n.tool_id`);
  }
  deletes.push(
    ...eventDeletes(
      projectId,
      gone.map((event) => event.id),
    ),
  );
}

export type RebuildDb = Pick<ReturnType<typeof getDb>, "transaction"> &
  Partial<Pick<ReturnType<typeof getDb>, "execute">>;

/** SQLSTATE of a transaction Postgres ended so that it can be run again: a serialization failure, a deadlock. */
const RETRYABLE = new Set(["40001", "40P01"]);

export interface RebuildOptions {
  /** Tries in all, the first included. */
  attempts?: number;
  /** Before the second try; doubled before each next one. */
  backoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (attempt: number, error: unknown) => void;
}

/**
 * `keepPartialTraces` and `removeRange` in one repeatable read. While the organization sends, its worker
 * changes the same rows (a tool's counter, above all) and Postgres ends the removal with a serialization
 * failure. Nothing was removed then, so it runs again on a new snapshot, a few times with a backoff.
 * Leaves in `range` the traces it removed.
 */
export async function rebuildRange(
  db: RebuildDb,
  range: ReplayRange,
  options: RebuildOptions = {},
): Promise<{ keptTraces: number; attempts: number }> {
  const { attempts = 5, backoffMs = 250, sleep = wait, onRetry } = options;
  for (let attempt = 1; ; attempt += 1) {
    // `keepPartialTraces` takes traces out of the range: of a try that rolled back, none.
    const tried = { ...range, traceIds: copyIds(range.traceIds) };
    try {
      let keptTraces = 0;
      // The copies of the Postgres rows (task lists, model calls) follow the commit (ADR-0025).
      const { execute } = db;
      const reader = execute ? { execute: execute.bind(db) } : undefined;
      const remove = () =>
        db.transaction(
          async (tx) => {
            keptTraces = await keepPartialTraces(tx, tried);
            await removeRange(tx, tried);
          },
          { isolationLevel: "repeatable read" },
        );
      await (reader ? withClickHouseWrites(reader, remove) : remove());
      range.traceIds = tried.traceIds;
      return { keptTraces, attempts: attempt };
    } catch (error) {
      if (attempt >= attempts || !RETRYABLE.has(sqlStateOf(error) ?? "")) throw error;
      onRetry?.(attempt, error);
      await sleep(backoffMs * 2 ** (attempt - 1) * (1 + Math.random() / 2));
    }
  }
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const copyIds = (map: Map<string, Set<string>>) =>
  new Map([...map].map(([key, ids]) => [key, new Set(ids)]));

/** Errors wrap the driver's: the SQLSTATE is on the first one in the chain that has it. */
export function sqlStateOf(error: unknown): string | undefined {
  for (let e = error; e instanceof Object; e = (e as { cause?: unknown }).cause) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
  }
  return undefined;
}

/**
 * One line for a failed query: its statement and why Postgres refused it. Drizzle's own message has the
 * statement and every parameter, and not the cause. The parameters are ids, left out.
 */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const query = (error as { query?: unknown }).query;
  const parts: string[] = [];
  if (typeof query === "string") {
    parts.push(`failed query: ${query.replace(/\s+/g, " ").trim().slice(0, 300)}`);
  } else {
    parts.push(error.message);
  }
  for (let e = error.cause; e instanceof Object; e = (e as { cause?: unknown }).cause) {
    const message = e instanceof Error ? e.message : String(e);
    const code = (e as { code?: unknown }).code;
    parts.push(typeof code === "string" ? `${message} (SQLSTATE ${code})` : message);
  }
  return parts.join(": ");
}

function* chunks(ids: Set<string>): Generator<string[]> {
  const all = [...ids];
  for (let i = 0; i < all.length; i += CHUNK) yield all.slice(i, i + CHUNK);
}

const textArray = (ids: string[]) =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::text[]`;

const uuidArray = (ids: string[]) =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

/**
 * Around a REBUILD: an envelope from outside the range is stored again only when it belongs to a removed
 * trace, so that a trace that began before the range is whole again.
 */
export function rebuildHandler(
  handler: EnvelopeHandler,
  range: ReplayRange,
  isMargin: (envelope: Envelope) => boolean,
): EnvelopeHandler {
  return async (envelope, delivery) => {
    if (isMargin(envelope)) {
      const removed = range.traceIds.get(envelope.projectId);
      if (!removed || !traceIdsOf(envelope).some((id) => removed.has(id))) {
        return { outcome: "ack" };
      }
    }
    return handler(envelope, delivery);
  };
}
