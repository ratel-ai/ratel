import { AsyncLocalStorage } from "node:async_hooks";
import type { ClickHouseClient, ClickHouseSettings } from "@clickhouse/client";
import { type SQL, sql } from "drizzle-orm";
import { clickHouse, clickHouseEnabled } from "@/lib/platform/clickhouse/client";
import { quoteIdentifier } from "@/lib/platform/clickhouse/migrate";
import {
  type BuiltRow,
  clickHouseOnly,
  isOnlyTable,
  ONLY_TABLES,
  type OnlyTable,
  readAfterWriteSettings,
  withOnlyRetries,
  writeVersion,
} from "@/lib/platform/clickhouse/only";
import { clickHouseMigrated } from "@/lib/platform/clickhouse/readiness-state";
import type { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";

/**
 * The dual write of telemetry (ADR-0025): each write goes to Postgres, the record, and then at once
 * to ClickHouse. Each ClickHouse table is a `ReplacingMergeTree(version, is_deleted)`, so a row
 * written again with a higher `version` replaces the old one, and one with `is_deleted = 1`
 * deletes it.
 *
 * A write site names the rows it changed (`writeClickHouse`); the table's reader reads them from
 * Postgres as they are now and writes them to ClickHouse, a row Postgres no longer has as a
 * delete. The version of a row is the time of the Postgres statement that read it, in
 * microseconds, taken before the read: a row read later, so newer, always has the higher version.
 * Two writers of one row, a backfill and the live writes can therefore run together.
 *
 * A write inside `withClickHouseWrites` waits until its work (the Postgres transaction) is done,
 * so ClickHouse never holds a row Postgres rolled back. A failed write is tried three times, then
 * logged and counted (`telemetry_write_failures`); the caller goes on. The reconcile and the
 * backfill repair what it missed. Without a ClickHouse URL nothing runs and the driver is never
 * loaded.
 *
 * With `telemetry.clickhouse.only` (`only.ts`), the four tables of `ONLY_TABLES` have no Postgres
 * row to read back: their write sites build the rows and write them with `writeClickHouseRows`,
 * which waits for the work in the same way but throws when the write fails. A read-back of one of
 * them (`writeClickHouse`) then throws instead of turning each key into a delete.
 */

const logger = getLogger("clickhouse-write");

/**
 * The ClickHouse tables of the dual write and the key of a row in each:
 * - `spans`, `logs`: the row id (`otel_spans.id`, `otel_logs.id`)
 * - `traces`, `trace_tasks`: the trace id
 * - `scores`: `<scorer id>:<trace id>`
 * - `scorers`: the scorer id
 * - `model_calls`: the `events.id`
 * - `tool_calls`, `trace_events`: the `trace_events.id`
 * - `trace_event_hits`: the `trace_events.id` of the hits' event (all its hits at once)
 */
export const COPIED_TABLES = [
  "spans",
  "logs",
  "traces",
  "scores",
  "scorers",
  "model_calls",
  "tool_calls",
  "trace_tasks",
  "trace_events",
  "trace_event_hits",
] as const;
export type CopiedTable = (typeof COPIED_TABLES)[number];

/** A changed row of a copied table: its project and its key in that table. */
export type ChangedRow = { projectId: string; key: string };

/** A Postgres row in ClickHouse's shape. Fields that start with `_` are the write's own, not written. */
export type CopyRow = Record<string, unknown> & { _key: string };

type Db = ReturnType<typeof getDb>;
/** What reads Postgres for a ClickHouse write: the database, or a transaction. */
export type ReadDb = Pick<Db, "execute">;
/** What the backfill and the reconcile use. */
export type CopyDb = Pick<Db, "execute" | "select" | "insert" | "update" | "delete">;

/**
 * Whether the dual write and the copy steps run: the deployment has a ClickHouse URL
 * (`telemetry.clickhouse.url`) and the migrations of the telemetry tables are complete
 * (`readiness-state.ts`). A half-migrated ClickHouse gets no write.
 */
export function clickHouseWritesEnabled(): boolean {
  return clickHouseEnabled() && clickHouseMigrated();
}

/** A Postgres timestamp as ClickHouse `DateTime64(6, 'UTC')` text, with its microseconds. */
export function chTime(column: SQL): SQL {
  return sql`to_char((${column}) at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US')`;
}

/** A jsonb object as a ClickHouse `Map(String, String)`: a string value as is, another as its JSON text. */
export function chMap(column: SQL): SQL {
  return sql`(select coalesce(jsonb_object_agg(e.key, case jsonb_typeof(e.value)
      when 'string' then e.value #>> '{}' else e.value::text end), '{}'::jsonb)
    from jsonb_each(coalesce(${column}, '{}'::jsonb)) as e)`;
}

/** The rows of a list of text keys, for `where x in ${keyList(keys)}`: one parameter however many. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function keyList(keys: readonly string[], type: "text" | "uuid" = "text"): SQL {
  // A key that is no uuid names no row of a uuid column (a wrong ClickHouse row): it is left out.
  const listed = type === "uuid" ? keys.filter((key) => UUID.test(key)) : keys;
  return sql`(select k.value::${sql.raw(type)} from jsonb_array_elements_text(${JSON.stringify(listed)}::jsonb) as k (value))`;
}

/** The version of the rows read next: the Postgres statement time, in microseconds. */
export async function readVersion(db: ReadDb): Promise<number> {
  const result = await db.execute(
    sql`select (extract(epoch from statement_timestamp()) * 1000000)::int8::text as version`,
  );
  const row = (result as unknown as { rows: { version: string }[] }).rows[0];
  return Number(row?.version);
}

/** The rows of a raw `execute`. */
export async function selectRows<T>(db: ReadDb, query: SQL): Promise<T[]> {
  const result = await db.execute(query);
  return (result as unknown as { rows: T[] }).rows;
}

/** Writes rows to a ClickHouse table, without the copy's own `_` fields. */
export async function insertClickHouseRows(
  client: ClickHouseClient,
  table: string,
  rows: readonly CopyRow[],
  settings: ClickHouseSettings = {},
): Promise<void> {
  if (rows.length === 0) return;
  const values = rows.map((row) =>
    Object.fromEntries(Object.entries(row).filter(([name]) => !name.startsWith("_"))),
  );
  await client.insert({
    table,
    values,
    format: "JSONEachRow",
    // Many small writes: ClickHouse batches them, and the write returns once they are stored.
    clickhouse_settings: { async_insert: 1, wait_for_async_insert: 1, ...settings },
  });
}

/**
 * Deletes rows from a ClickHouse table: writes each live row whose `keyExpr` is one of `keys`
 * again with `is_deleted = 1` and the higher `version`. Its sorting key stays the same, so the
 * delete replaces it. A key with no row writes nothing.
 */
export async function deleteClickHouseRows(
  client: ClickHouseClient,
  table: string,
  projectId: string,
  keyExpr: string,
  keys: readonly string[],
  version: number,
): Promise<void> {
  if (keys.length === 0) return;
  const name = quoteIdentifier(table);
  await client.command({
    query: `INSERT INTO ${name}
      SELECT * REPLACE ({version:UInt64} AS version, toUInt8(1) AS is_deleted)
      FROM ${name} FINAL
      WHERE project_id = {projectId:String} AND (${keyExpr}) IN {keys:Array(String)}`,
    query_params: { version, projectId, keys: [...keys] },
  });
}

/**
 * The sorting key of a table after `project_id`, when it can change in Postgres: the UTC day of
 * `day` (a span's start), then `columns`. A row whose key changed is a new row in ClickHouse.
 */
export type SortKey = { day: string; columns: readonly string[] };

/** A sorting key as ClickHouse SQL: an `Array(String)` of the day and the columns. */
function sortKeySql(sortKey: SortKey): string {
  const columns = sortKey.columns.map((column) => `toString(${quoteIdentifier(column)})`);
  return `[toString(toDate(${quoteIdentifier(sortKey.day)})), ${columns.join(", ")}]`;
}

/** The sorting key of a row read from Postgres: its day column is ClickHouse text (`chTime`). */
function rowSortKey(row: CopyRow, sortKey: SortKey): string[] {
  return [
    String(row[sortKey.day]).slice(0, 10),
    ...sortKey.columns.map((column) => String(row[column] ?? "")),
  ];
}

/**
 * Deletes the live rows of these keys that sit under an older sorting key: a row whose key moved in
 * Postgres (a span's start on another day) is a new row in ClickHouse, and the one under its old key
 * must go. It reads without `FINAL`: the stored versions of these keys only (the `id` skip index
 * finds them, migration `0009_id_index`), grouped by sorting key. It writes a delete row only for a
 * live sorting key that differs from the row's key now; most writes moved nothing and write none.
 */
export async function deleteMovedClickHouseRows(
  client: ClickHouseClient,
  table: string,
  projectId: string,
  keyExpr: string,
  sortKey: SortKey,
  rows: readonly CopyRow[],
  version: number,
  settings: ClickHouseSettings = {},
): Promise<void> {
  if (rows.length === 0) return;
  const name = quoteIdentifier(table);
  const current = new Map(rows.map((row) => [row._key, JSON.stringify(rowSortKey(row, sortKey))]));
  const result = await client.query({
    query: `SELECT toString(${keyExpr}) AS _k, ${sortKeySql(sortKey)} AS _sort
      FROM ${name}
      WHERE project_id = {projectId:String} AND (${keyExpr}) IN {keys:Array(String)}
      GROUP BY _k, _sort
      HAVING argMax(is_deleted, version) = 0`,
    query_params: { projectId, keys: [...current.keys()] },
    format: "JSONEachRow",
  });
  const stored = (await result.json()) as { _k: string; _sort: string[] }[];
  const moved = stored
    .filter((row) => {
      const now = current.get(row._k);
      return now !== undefined && now !== JSON.stringify(row._sort);
    })
    .map((row) => [row._k, ...row._sort]);
  if (moved.length === 0) return;
  // One delete row per old key: its newest stored version, written again as deleted.
  await client.command({
    query: `INSERT INTO ${name}
      SELECT * REPLACE ({version:UInt64} AS version, toUInt8(1) AS is_deleted)
      FROM ${name}
      WHERE project_id = {projectId:String} AND (${keyExpr}) IN {keys:Array(String)}
        AND arrayConcat([toString(${keyExpr})], ${sortKeySql(sortKey)}) IN {moved:Array(Array(String))}
      ORDER BY version DESC
      LIMIT 1 BY ${keyExpr}, ${sortKeySql(sortKey)}`,
    clickhouse_settings: settings,
    query_params: {
      version,
      projectId,
      keys: [...new Set(moved.map((row) => row[0] as string))],
      moved,
    },
  });
}

/** How a table's rows are read from Postgres, by key, in ClickHouse's shape. */
export type TableReader = {
  table: CopiedTable;
  /** The ClickHouse expression of a row's key, to delete the keys Postgres no longer has. */
  keyExpr: string;
  /** The rows of these keys that Postgres has, with `_key` set. */
  read(db: ReadDb, projectId: string, keys: readonly string[], version: number): Promise<CopyRow[]>;
  /**
   * The sorting key after `project_id`, when it can change in Postgres (a span's start): a row
   * whose key moved is deleted under its old key (`deleteMovedClickHouseRows`).
   */
  sortKey?: SortKey;
  /** Tables whose rows go with a deleted row (a scorer's scores): `column` holds the deleted key. */
  cascade?: ReadonlyArray<{ table: string; column: string }>;
};

/**
 * Makes ClickHouse hold what Postgres holds for these keys of one project: each row Postgres has is
 * written as a new version (and deleted under an old sorting-key time when it moved), each key it
 * no longer has is deleted, with the rows that go with it (`cascade`). The dual write, the
 * backfill and the reconcile's repair all run it.
 */
export async function syncKeys(
  client: ClickHouseClient,
  db: ReadDb,
  copy: TableReader,
  projectId: string,
  keys: readonly string[],
  version: number,
): Promise<{ copied: number; deleted: number }> {
  if (keys.length === 0) return { copied: 0, deleted: 0 };
  const rows = await copy.read(db, projectId, keys, version);
  await insertClickHouseRows(client, copy.table, rows);
  if (copy.sortKey) {
    await deleteMovedClickHouseRows(
      client,
      copy.table,
      projectId,
      copy.keyExpr,
      copy.sortKey,
      rows,
      version,
    );
  }
  const found = new Set(rows.map((row) => row._key));
  const gone = keys.filter((key) => !found.has(key));
  await deleteClickHouseRows(client, copy.table, projectId, copy.keyExpr, gone, version);
  for (const other of copy.cascade ?? []) {
    await deleteClickHouseRows(client, other.table, projectId, other.column, gone, version);
  }
  return { copied: rows.length, deleted: gone.length };
}

// --- the dual write -------------------------------------------------------------------------------

/** A write of built rows (`writeClickHouseRows`): one table, one project. */
type OnlyWrite = {
  db: ReadDb | null;
  writer: OnlyWriter;
  projectId: string;
  rows: BuiltRow[];
  moved: boolean;
};
type Pending = {
  db: ReadDb;
  writes: { reader: TableReader; rows: ChangedRow[] }[];
  only: OnlyWrite[];
};
const pendingWrites = new AsyncLocalStorage<Pending>();

/**
 * Runs `work`, a Postgres transaction of telemetry rows on `db`, and then the ClickHouse writes it
 * asked for (`writeClickHouse`), read with `db` once the transaction is done. Nested, the outermost
 * one writes. A write site that opens its own transaction wraps it:
 * `withClickHouseWrites(db, () => db.transaction(async (tx) => ...))`.
 */
export async function withClickHouseWrites<T>(db: ReadDb, work: () => Promise<T>): Promise<T> {
  if (pendingWrites.getStore()) return work();
  const only = clickHouseOnly();
  if (!only && !clickHouseWritesEnabled()) return work();
  const pending: Pending = { db, writes: [], only: [] };
  const result = await pendingWrites.run(pending, work);
  if (clickHouseWritesEnabled()) {
    for (const write of pending.writes) await writeNow(pending.db, write.reader, write.rows);
  }
  // With the setting on, these throw: the unit of work fails and is tried again.
  for (const write of pending.only) await writeOnlyNow(write);
  return result;
}

/**
 * Writes these rows of a table to ClickHouse as Postgres holds them now: a row Postgres has as a
 * new version, a key it no longer has as a delete. Inside `withClickHouseWrites` it waits until the
 * transaction is done; outside, call it after the commit. It never throws: a failure is logged and
 * counted. Without a ClickHouse URL it does nothing.
 */
export async function writeClickHouse(
  db: ReadDb,
  reader: TableReader,
  rows: readonly ChangedRow[],
): Promise<void> {
  if (rows.length === 0) return;
  refuseOnlyReadBack(reader.table);
  // A stage writes its rows when it ends (`withClickHouseStage`).
  if (isOnlyTable(reader.table) && stagedTables.getStore()?.has(reader.table)) return;
  if (!clickHouseWritesEnabled()) return;
  const pending = pendingWrites.getStore();
  if (pending) {
    pending.writes.push({ reader, rows: [...rows] });
    return;
  }
  await writeNow(db, reader, rows);
}

/**
 * `writeClickHouse` for the rows `select` returns, as `(project_id, row_key)`. The select runs at
 * once on `db` (before a delete, it finds what the delete removes); the write follows the rules
 * of `writeClickHouse`.
 */
export async function writeClickHouseWhere(
  db: ReadDb,
  reader: TableReader,
  select: SQL,
): Promise<void> {
  if (!clickHouseWritesEnabled() && !clickHouseOnly()) return;
  const rows = await selectRows<{ project_id: string; row_key: string }>(
    db,
    sql`select distinct m.project_id::text as project_id, m.row_key::text as row_key
      from (${select}) as m (project_id, row_key)`,
  );
  await writeClickHouse(
    db,
    reader,
    rows.map((row) => ({ projectId: row.project_id, key: row.row_key })),
  );
}

/**
 * Runs a data-changing statement and writes the rows it changed to ClickHouse: `change` is an
 * insert, update or delete that returns `(project_id, row_key)` (the key as text), and `ctes` the
 * common table expressions it reads, if any. Returns the statement's result, the changed rows.
 */
export async function executeAndWrite(
  db: ReadDb,
  reader: TableReader,
  change: SQL,
  ctes?: SQL,
): Promise<Awaited<ReturnType<ReadDb["execute"]>>> {
  const result = await db.execute(
    sql`with ${ctes ? sql`${ctes}, ` : sql``}changed_rows as (${change}) select * from changed_rows`,
  );
  const rows = (result as unknown as { rows: { project_id: string; row_key: string }[] }).rows;
  await writeClickHouse(
    db,
    reader,
    rows.map((row) => ({ projectId: String(row.project_id), key: String(row.row_key) })),
  );
  return result;
}

/**
 * With the setting on, Postgres holds no row of the four tables, so a read-back would write each
 * key as a delete: it throws. A site that changes rows of them builds the rows instead
 * (`writeClickHouseRows`).
 */
function refuseOnlyReadBack(table: CopiedTable): void {
  if (!isOnlyTable(table) || !clickHouseOnly()) return;
  if (stagedTables.getStore()?.has(table)) return;
  throw new Error(
    `CLICKHOUSE_ONLY: ${ONLY_TABLES[table]} has no Postgres rows to write to ClickHouse; build the ${table} rows (writeClickHouseRows)`,
  );
}

/**
 * The tables of the four whose Postgres rows are a stage here: temporary copies of ClickHouse rows
 * that a job changes in place with its own SQL (`synthesis/traces/clickhouse-stage.ts`). A read-back
 * of them is allowed, and their writes wait for the stage, which writes the rows that changed.
 */
const stagedTables = new AsyncLocalStorage<ReadonlySet<OnlyTable>>();

export function runWithStagedTables<T>(
  tables: ReadonlySet<OnlyTable>,
  work: () => Promise<T>,
): Promise<T> {
  return stagedTables.run(tables, work);
}

/** What a write of built rows needs of its table: the reader's table, key and sorting key. */
export type OnlyWriter = Pick<TableReader, "keyExpr" | "sortKey"> & { table: OnlyTable };

/**
 * Writes rows that a write site built (each table's builder) to one of the four tables, with the
 * setting `telemetry.clickhouse.only` on: no Postgres read. Inside `withClickHouseWrites` it waits
 * until the work is done; outside, it writes at once. A failure throws after three tries
 * (`ClickHouseOnlyWriteError`). With `moved`, a row whose sorting key changed (a rewritten span
 * with another start) is deleted under its old key. `db`, when given, counts a failure in
 * `telemetry_write_failures`. With `now`, it writes at once also inside `withClickHouseWrites`: a
 * failure then fails the transaction around it too (the trace events, whose Postgres counters must
 * not commit without them).
 */
export async function writeClickHouseRows(
  db: ReadDb | null,
  writer: OnlyWriter,
  projectId: string,
  rows: readonly BuiltRow[],
  { moved = false, now = false }: { moved?: boolean; now?: boolean } = {},
): Promise<void> {
  if (rows.length === 0) return;
  const write: OnlyWrite = { db, writer, projectId, rows: [...rows], moved };
  const pending = pendingWrites.getStore();
  if (pending && !now) {
    pending.only.push(write);
    return;
  }
  await writeOnlyNow(write);
}

async function writeOnlyNow({ db, writer, projectId, rows, moved }: OnlyWrite): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += WRITE_CHUNK) {
    const chunk = rows.slice(offset, offset + WRITE_CHUNK);
    await withOnlyRetries(
      writer.table,
      projectId,
      chunk.length,
      async (client) => {
        // With a cluster, every replica holds the rows when this returns (`readAfterWriteSettings`).
        const settings = await readAfterWriteSettings(client);
        await insertClickHouseRows(client, writer.table, chunk as CopyRow[], settings);
        if (moved && writer.sortKey) {
          await deleteMovedClickHouseRows(
            client,
            writer.table,
            projectId,
            writer.keyExpr,
            writer.sortKey,
            chunk as CopyRow[],
            writeVersion(),
            settings,
          );
        }
      },
      (message) =>
        db ? countWriteFailure(db, writer.table, chunk.length, message) : Promise.resolve(),
    );
  }
}

/** Keys per ClickHouse write: one Postgres read and one insert. */
const WRITE_CHUNK = 1_000;
/** The waits before the second and the third try, in ms. */
const RETRY_WAITS_MS = [100, 500];

async function writeNow(
  db: ReadDb,
  reader: TableReader,
  rows: readonly ChangedRow[],
): Promise<void> {
  const byProject = new Map<string, Set<string>>();
  for (const row of rows) {
    const keys = byProject.get(row.projectId) ?? new Set<string>();
    keys.add(row.key);
    byProject.set(row.projectId, keys);
  }
  for (const [projectId, keySet] of byProject) {
    const keys = [...keySet];
    for (let offset = 0; offset < keys.length; offset += WRITE_CHUNK) {
      const chunk = keys.slice(offset, offset + WRITE_CHUNK);
      let error: unknown;
      for (let attempt = 0; attempt <= RETRY_WAITS_MS.length; attempt += 1) {
        if (attempt > 0) await wait(RETRY_WAITS_MS[attempt - 1] ?? 0);
        try {
          const client = await clickHouse();
          if (!client) return;
          await syncKeys(client, db, reader, projectId, chunk, await readVersion(db));
          error = undefined;
          break;
        } catch (failure) {
          error = failure;
        }
      }
      if (error !== undefined) await recordWriteFailure(db, reader.table, projectId, chunk, error);
    }
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Logs a write that failed after its tries and counts it per table. Never throws. */
async function recordWriteFailure(
  db: ReadDb,
  table: CopiedTable,
  projectId: string,
  keys: readonly string[],
  error: unknown,
): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  logger.warn({ table, projectId, rows: keys.length, error: message }, "clickhouse_write_failed");
  await countWriteFailure(db, table, keys.length, message);
}

/** Counts a failed write per table in `telemetry_write_failures`. Never throws. */
async function countWriteFailure(
  db: ReadDb,
  table: CopiedTable,
  rows: number,
  message: string,
): Promise<void> {
  try {
    await db.execute(sql`insert into telemetry_write_failures as f
        (table_name, failures, rows, last_failed_at, last_error)
      values (${table}, 1, ${rows}, now(), ${message.slice(0, 1_000)})
      on conflict (table_name) do update set failures = f.failures + 1,
        rows = f.rows + excluded.rows, last_failed_at = excluded.last_failed_at,
        last_error = excluded.last_error`);
  } catch (failure) {
    logger.warn(
      { table, error: failure instanceof Error ? failure.message : String(failure) },
      "clickhouse_write_failure_not_counted",
    );
  }
}
