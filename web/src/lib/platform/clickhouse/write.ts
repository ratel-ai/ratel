import type { ClickHouseClient } from "@clickhouse/client";
import { type SQL, sql } from "drizzle-orm";
import type { DrainStep } from "@/lib/contracts/registry";
import {
  type CopiedTable,
  type CopyCursor,
  clearChanged,
  copyEnabled,
  type OutboxDb,
  outboxLagMs,
  readChanged,
  readCopyCursor,
  writeCopyCursor,
} from "@/lib/jobs/telemetry-outbox/outbox";
import { clickHouse } from "@/lib/platform/clickhouse/client";
import { quoteIdentifier } from "@/lib/platform/clickhouse/migrate";
import { getDb } from "@/lib/platform/db/client";
import { settledBefore } from "@/lib/platform/db/settled-before";

/**
 * The copy of telemetry from Postgres to ClickHouse (ADR-0024). Postgres is the record; each
 * ClickHouse table is a `ReplacingMergeTree(version, is_deleted)`, so a row written again with a
 * higher `version` replaces the old one, and one with `is_deleted = 1` deletes it.
 *
 * The version of a row is the time of the Postgres statement that read it, in microseconds,
 * taken before the read: a row read later, so newer, always has the higher version. A backfill
 * and the live copy can therefore run together.
 */

/** A Postgres row in ClickHouse's shape. Fields that start with `_` are the copy's own, not written. */
export type CopyRow = Record<string, unknown> & { _key: string };

export type CopyDb = Pick<ReturnType<typeof getDb>, "execute" | "update"> & OutboxDb;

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
export async function readVersion(db: CopyDb): Promise<number> {
  const result = await db.execute(
    sql`select (extract(epoch from statement_timestamp()) * 1000000)::int8::text as version`,
  );
  const row = (result as unknown as { rows: { version: string }[] }).rows[0];
  return Number(row?.version);
}

/** The rows of a raw `execute`. */
export async function selectRows<T>(db: Pick<CopyDb, "execute">, query: SQL): Promise<T[]> {
  const result = await db.execute(query);
  return (result as unknown as { rows: T[] }).rows;
}

/** Writes rows to a ClickHouse table, without the copy's own `_` fields. */
export async function insertClickHouseRows(
  client: ClickHouseClient,
  table: string,
  rows: readonly CopyRow[],
): Promise<void> {
  if (rows.length === 0) return;
  const values = rows.map((row) =>
    Object.fromEntries(Object.entries(row).filter(([name]) => !name.startsWith("_"))),
  );
  await client.insert({ table, values, format: "JSONEachRow" });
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
 * Deletes the older rows of these keys that sit under another sorting key: a row whose
 * `column` (a time in the sorting key, such as a span's start) moved in Postgres is a new row in
 * ClickHouse, and the one under its old time must go.
 */
export async function deleteMovedClickHouseRows(
  client: ClickHouseClient,
  table: string,
  projectId: string,
  keyExpr: string,
  column: string,
  rows: readonly CopyRow[],
  version: number,
): Promise<void> {
  if (rows.length === 0) return;
  const name = quoteIdentifier(table);
  await client.command({
    query: `INSERT INTO ${name}
      SELECT * REPLACE ({version:UInt64} AS version, toUInt8(1) AS is_deleted)
      FROM ${name} FINAL
      WHERE project_id = {projectId:String} AND (${keyExpr}) IN {keys:Array(String)}
        AND concat(${keyExpr}, '|', toString(${quoteIdentifier(column)})) NOT IN {current:Array(String)}`,
    query_params: {
      version,
      projectId,
      keys: rows.map((row) => row._key),
      current: rows.map((row) => `${row._key}|${String(row[column])}`),
    },
  });
}

/** A copy step's result, on the drain tick's log line: rows written, rows deleted, and its lag. */
export type CopyResult = { copied: number; deleted: number; lagMs: number; caughtUp: boolean };

export type CopyOptions = {
  db: CopyDb;
  /** The ClickHouse client; the shared one by default. */
  client?: ClickHouseClient;
  batchSize?: number;
  timeBudgetMs?: number;
  /** A cursor copy's distance behind `now()`, in ms (5 s by default; tests use 0). */
  lagMs?: number;
  now?: () => number;
};

/** What a table's copy reads from Postgres, by outbox key. */
export type OutboxCopy = {
  table: CopiedTable;
  /** The ClickHouse expression of a row's outbox key, to delete the keys Postgres no longer has. */
  keyExpr: string;
  /** The rows of these keys that Postgres has, with `_key` set. */
  read(db: CopyDb, projectId: string, keys: readonly string[], version: number): Promise<CopyRow[]>;
  /**
   * A time of the sorting key that can change in Postgres (a span's start): a row that moved is
   * deleted under its old time.
   */
  movedColumn?: string;
  /** Tables whose rows go with a deleted row (a scorer's scores): `column` holds the deleted key. */
  cascade?: ReadonlyArray<{ table: string; column: string }>;
};

const DEFAULT_BATCH = 1_000;
const DEFAULT_BUDGET_MS = 10_000;

async function clientOf(options: CopyOptions): Promise<ClickHouseClient | null> {
  if (options.client) return options.client;
  if (!copyEnabled()) return null;
  return clickHouse();
}

/**
 * Makes ClickHouse hold what Postgres holds for these keys of one project: each row Postgres has is
 * written as a new version (and deleted under an old sorting-key time when it moved), each key it
 * no longer has is deleted, with the rows that go with it (`cascade`). The outbox copy, the
 * backfill and the reconcile's repair all run it.
 */
export async function syncKeys(
  client: ClickHouseClient,
  db: CopyDb,
  copy: OutboxCopy,
  projectId: string,
  keys: readonly string[],
  version: number,
): Promise<{ copied: number; deleted: number }> {
  if (keys.length === 0) return { copied: 0, deleted: 0 };
  const rows = await copy.read(db, projectId, keys, version);
  await insertClickHouseRows(client, copy.table, rows);
  if (copy.movedColumn) {
    await deleteMovedClickHouseRows(
      client,
      copy.table,
      projectId,
      copy.keyExpr,
      copy.movedColumn,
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

/**
 * Copies the rows the outbox marked for `copy.table`, batch by batch, until none is left or the
 * time is up. A key Postgres no longer has is deleted in ClickHouse. A batch's marks are deleted
 * only after its rows are in ClickHouse: a failure leaves them for the next tick.
 */
export async function copyOutbox(
  copy: OutboxCopy,
  options: CopyOptions,
): Promise<CopyResult | undefined> {
  const client = await clientOf(options);
  if (!client) return undefined;
  const { db } = options;
  const now = options.now ?? Date.now;
  const started = now();
  const budget = options.timeBudgetMs ?? DEFAULT_BUDGET_MS;
  const result: CopyResult = { copied: 0, deleted: 0, lagMs: 0, caughtUp: false };
  while (now() - started < budget) {
    const entries = await readChanged(db, copy.table, options.batchSize ?? DEFAULT_BATCH);
    if (entries.length === 0) {
      result.caughtUp = true;
      break;
    }
    const version = await readVersion(db);
    const byProject = new Map<string, Set<string>>();
    for (const entry of entries) {
      const keys = byProject.get(entry.projectId) ?? new Set<string>();
      keys.add(entry.key);
      byProject.set(entry.projectId, keys);
    }
    for (const [projectId, keySet] of byProject) {
      const synced = await syncKeys(client, db, copy, projectId, [...keySet], version);
      result.copied += synced.copied;
      result.deleted += synced.deleted;
    }
    await clearChanged(
      db,
      entries.map((entry) => entry.id),
    );
  }
  result.lagMs = await outboxLagMs(db, copy.table);
  return result;
}

/** What a table's cursor copy reads: new rows of an append-mostly source, in `(received_at, id)` order. */
export type CursorCopy = {
  /** The copy's name in `telemetry_copy_cursors`. */
  step: string;
  table: CopiedTable;
  /** The Postgres table, with a `(received_at, id)` index. */
  source: string;
  /**
   * Up to `limit` rows after `cursor` and received before `before`, in `(received_at, id)` order,
   * each with `_received_at` (Postgres text) and `_row_id`.
   */
  readAfter(
    db: CopyDb,
    cursor: CopyCursor,
    before: SQL,
    limit: number,
    version: number,
  ): Promise<CopyRow[]>;
};

/** How far behind `now()` a cursor copy stays, as the trace summary sweep (`settledBefore`). */
const CURSOR_LAG_MS = 5_000;

/**
 * Copies the new rows of `copy.source` from its cursor on, in batches, until it reaches the rows
 * that may still be uncommitted (`settledBefore`) or the time is up. The cursor moves after a
 * batch is in ClickHouse; a failure copies the batch again on the next tick.
 */
export async function copyCursor(
  copy: CursorCopy,
  options: CopyOptions,
): Promise<CopyResult | undefined> {
  const client = await clientOf(options);
  if (!client) return undefined;
  const { db } = options;
  const now = options.now ?? Date.now;
  const started = now();
  const budget = options.timeBudgetMs ?? DEFAULT_BUDGET_MS;
  const result: CopyResult = { copied: 0, deleted: 0, lagMs: 0, caughtUp: false };
  let cursor = await readCopyCursor(db, copy.step);
  while (now() - started < budget) {
    const version = await readVersion(db);
    const rows = await copy.readAfter(
      db,
      cursor,
      settledBefore(options.lagMs ?? CURSOR_LAG_MS),
      options.batchSize ?? DEFAULT_BATCH,
      version,
    );
    if (rows.length === 0) {
      result.caughtUp = true;
      break;
    }
    await insertClickHouseRows(client, copy.table, rows);
    const last = rows[rows.length - 1] as CopyRow;
    cursor = { receivedAt: String(last._received_at), rowId: String(last._row_id) };
    await writeCopyCursor(db, copy.step, cursor);
    result.copied += rows.length;
  }
  const [lag] = await selectRows<{ lag: string | null }>(
    db,
    sql`select extract(epoch from (now() - min(n.received_at))) * 1000 as lag from (
      select received_at from ${sql.identifier(copy.source)}
      where (received_at, id) > (${cursor.receivedAt}::timestamptz, ${cursor.rowId}::uuid)
      order by received_at, id limit 1) as n`,
  );
  result.lagMs = lag?.lag == null ? 0 : Math.max(0, Math.round(Number(lag.lag)));
  return result;
}

/** One copy of a step: a cursor copy or an outbox copy, run with the step's options. */
export type CopyRun = (options: CopyOptions) => Promise<CopyResult | undefined>;

export const runCursorCopy =
  (copy: CursorCopy): CopyRun =>
  (options) =>
    copyCursor(copy, options);

export const runOutboxCopy =
  (copy: OutboxCopy): CopyRun =>
  (options) =>
    copyOutbox(copy, options);

/**
 * A drain step that runs a module's copies to ClickHouse, one after another. Without a ClickHouse
 * URL it does nothing and reports nothing. Its result, on the tick's log line, has the rows each
 * table got and its lag: `<prefix>Copied`, `<prefix>Deleted`, `<prefix>CopyLagMs`, the largest
 * lag of its copies.
 */
export function clickHouseCopyStep(
  name: string,
  prefix: string,
  runs: readonly CopyRun[],
  db: () => CopyDb = () => getDb(),
): DrainStep {
  return {
    name,
    phase: "after",
    run: async () => {
      if (!copyEnabled()) return undefined;
      let copied = 0;
      let deleted = 0;
      let lagMs = 0;
      for (const run of runs) {
        const result = await run({ db: db() });
        if (!result) continue;
        copied += result.copied;
        deleted += result.deleted;
        lagMs = Math.max(lagMs, result.lagMs);
      }
      return {
        [`${prefix}Copied`]: copied,
        [`${prefix}Deleted`]: deleted,
        [`${prefix}CopyLagMs`]: lagMs,
      };
    },
  };
}
