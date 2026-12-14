import type { ClickHouseClient } from "@clickhouse/client";
import { and, asc, eq, isNotNull, type SQL, sql } from "drizzle-orm";
import { quoteIdentifier } from "@/lib/platform/clickhouse/migrate";
import { clickHouseOnly, isOnlyTable } from "@/lib/platform/clickhouse/only";
import { telemetryBackfills } from "@/lib/platform/clickhouse/schema";
import { type CopyDb, readVersion, selectRows, syncKeys, type TableReader } from "./write";

/**
 * The backfill of telemetry from Postgres to ClickHouse (ADR-0025): for one project, each day of
 * each copied table, newest day first. It is safe beside the dual write: a row's version is the
 * time of its Postgres read, so a later live write wins. It is also the repair (the reconcile runs
 * it for a project-day that differs) and the bridge for test fixtures that seed Postgres with SQL.
 */

/** A copied table as the backfill, the reconcile and the ClickHouse retention see it. */
export type TelemetryTable = {
  /** How a key's rows are read from Postgres and written to ClickHouse. */
  copy: TableReader;
  /** The ClickHouse time column whose UTC day the backfill and the reconcile go by. */
  chDay: string;
  /**
   * The project's rows in Postgres with that time in `[from, to)` (ISO times), as
   * `(row_key text, day date)`: the same key and the same UTC day as in ClickHouse. With
   * `receivedColumn`, also `received timestamptz`: the same time as that column.
   */
  pgDays(projectId: string, from: string, to: string): SQL;
  /**
   * The first UTC day in `[from, to)` (ISO times) with a row of the project, as `(day text)`, null
   * when there is none: an index probe. With it, the reconcile counts Postgres one day per
   * statement, only on the days that have rows.
   */
  pgNextDay?(projectId: string, from: string, to: string): SQL;
  /**
   * The ClickHouse column of the time a row was received (`received_at`), set when it arrives (a
   * span written again gets a new one). With it, the reconcile compares only the rows received
   * before its cutoff, so rows that arrive while it counts make no difference. A table without one
   * (its times change with the row) has only the second count of a differing day, which also
   * covers a row received again between the two counts.
   */
  receivedColumn?: string;
  /** False for a table ClickHouse derives (task lists): its counts are not Postgres rows. */
  reconcile: boolean;
  /**
   * The Postgres prune this table repeats in ClickHouse: rows whose `column` is older than `days`,
   * and that match `where` (ClickHouse SQL), outside the projects on hold.
   */
  retention?: { column: string; days: () => number; where?: string };
  /**
   * What runs after this table's retention delete, with the cutoff (ClickHouse time text), the
   * held projects and the deployment's ` ON CLUSTER …` (or empty): the upkeep of a table derived from it (the agent run rollup of `spans`), which a
   * `DELETE` does not reach through its views.
   */
  afterRetention?: (
    client: ClickHouseClient,
    cutoff: string,
    held: readonly string[],
    onCluster: string,
  ) => Promise<void>;
};

const tables = new Map<string, TelemetryTable>();

/** Each module adds its tables when it loads (`clickhouse-write.ts`). */
export function registerTelemetryTable(table: TelemetryTable): TelemetryTable {
  tables.set(table.copy.table, table);
  return table;
}

export function telemetryTables(): TelemetryTable[] {
  return [...tables.values()];
}

/**
 * The tables the backfill and the reconcile copy from Postgres. With ClickHouse as the only store
 * (`telemetry.clickhouse.only`), the four tables of `ONLY_TABLES` are not among them: Postgres
 * holds no row of them, and a copy would delete each ClickHouse row as gone.
 */
export function copiedTables(): TelemetryTable[] {
  const only = clickHouseOnly();
  return telemetryTables().filter((table) => !(only && isOnlyTable(table.copy.table)));
}

/** Keys per sync: a page of the Postgres read and of the ClickHouse insert. */
const KEY_CHUNK = 1_000;
const DAY_MS = 86_400_000;

export function dayOf(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

export function addDays(day: string, days: number): string {
  return dayOf(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS);
}

/** A day's start as a ClickHouse `DateTime64` parameter and as a Postgres timestamp. */
function startOf(day: string): string {
  return `${day} 00:00:00`;
}

/** The keys of the project's rows in ClickHouse with their day in `[from, to)`. */
async function clickHouseKeys(
  client: ClickHouseClient,
  table: TelemetryTable,
  projectId: string,
  from: string,
  to: string,
): Promise<string[]> {
  const result = await client.query({
    query: `SELECT DISTINCT toString(${table.copy.keyExpr}) AS k
      FROM ${quoteIdentifier(table.copy.table)} FINAL
      WHERE project_id = {projectId:String}
        AND ${quoteIdentifier(table.chDay)} >= {from:DateTime64(6, 'UTC')}
        AND ${quoteIdentifier(table.chDay)} < {to:DateTime64(6, 'UTC')}`,
    query_params: { projectId, from: startOf(from), to: startOf(to) },
    format: "JSONEachRow",
  });
  return ((await result.json()) as { k: string }[]).map((row) => row.k);
}

/**
 * Makes one day of one table of a project equal in both stores: every key Postgres or ClickHouse
 * has that day is synced (`syncKeys`), so a row ClickHouse lacks is written, a changed one written
 * again, and one Postgres no longer has deleted.
 */
export async function backfillDay(
  client: ClickHouseClient,
  db: CopyDb,
  table: TelemetryTable,
  projectId: string,
  day: string,
): Promise<{ copied: number; deleted: number }> {
  const next = addDays(day, 1);
  const pg = await selectRows<{ row_key: string }>(
    db,
    sql`select d.row_key from (${table.pgDays(projectId, `${day}T00:00:00Z`, `${next}T00:00:00Z`)}) as d`,
  );
  const ch = await clickHouseKeys(client, table, projectId, day, next);
  const keys = [...new Set([...pg.map((row) => row.row_key), ...ch])];
  let copied = 0;
  let deleted = 0;
  for (let offset = 0; offset < keys.length; offset += KEY_CHUNK) {
    const version = await readVersion(db);
    const synced = await syncKeys(
      client,
      db,
      table.copy,
      projectId,
      keys.slice(offset, offset + KEY_CHUNK),
      version,
    );
    copied += synced.copied;
    deleted += synced.deleted;
  }
  return { copied, deleted };
}

/** The oldest and the newest day of the project's rows, in Postgres or in ClickHouse. */
async function dayRange(
  client: ClickHouseClient,
  db: CopyDb,
  projectId: string,
): Promise<{ oldest: string; newest: string } | null> {
  const days: string[] = [];
  for (const table of copiedTables()) {
    const [pg] = await selectRows<{ oldest: string | null; newest: string | null }>(
      db,
      sql`select min(d.day)::text as oldest, max(d.day)::text as newest
        from (${table.pgDays(projectId, "1970-01-01T00:00:00Z", "9999-01-01T00:00:00Z")}) as d`,
    );
    if (pg?.oldest && pg.newest) days.push(pg.oldest, pg.newest);
    const result = await client.query({
      query: `SELECT toString(min(toDate(${quoteIdentifier(table.chDay)}))) AS oldest,
          toString(max(toDate(${quoteIdentifier(table.chDay)}))) AS newest, count() AS n
        FROM ${quoteIdentifier(table.copy.table)} FINAL WHERE project_id = {projectId:String}`,
      query_params: { projectId },
      format: "JSONEachRow",
    });
    const [ch] = (await result.json()) as { oldest: string; newest: string; n: string | number }[];
    if (ch && Number(ch.n) > 0) days.push(ch.oldest, ch.newest);
  }
  if (days.length === 0) return null;
  days.sort();
  return { oldest: days[0] as string, newest: days[days.length - 1] as string };
}

export type BackfillState = {
  projectId: string;
  newestDay: string;
  oldestDay: string;
  nextDay: string | null;
  rowsCopied: number;
  startedAt: Date;
  updatedAt: Date;
  finishedAt: Date | null;
};

/**
 * Starts the backfill of a project: from today (or its newest row) back to its oldest day in either
 * store. A backfill
 * that runs already starts again from today.
 */
export async function startBackfill(
  client: ClickHouseClient,
  db: CopyDb,
  projectId: string,
  now: number = Date.now(),
): Promise<BackfillState> {
  // From today, or from the newest row when a clock put one later.
  const range = await dayRange(client, db, projectId);
  const today = dayOf(now);
  const newest = range && range.newest > today ? range.newest : today;
  const oldest = range && range.oldest < newest ? range.oldest : newest;
  const values = {
    projectId,
    newestDay: newest,
    oldestDay: oldest,
    nextDay: newest,
    rowsCopied: 0,
    startedAt: new Date(now),
    updatedAt: new Date(now),
    finishedAt: null,
  };
  const [row] = await db
    .insert(telemetryBackfills)
    .values(values)
    .onConflictDoUpdate({ target: telemetryBackfills.projectId, set: values })
    .returning();
  return row as BackfillState;
}

export async function backfillState(db: CopyDb, projectId: string): Promise<BackfillState | null> {
  const [row] = await db
    .select()
    .from(telemetryBackfills)
    .where(eq(telemetryBackfills.projectId, projectId));
  return (row as BackfillState | undefined) ?? null;
}

export type BackfillRun = { projects: number; days: number; copied: number; deleted: number };

/** The time a drain gives the backfill step, and the reconcile step. */
export const COPY_STEP_BUDGET_MS = 20_000;

/**
 * Goes on with the unfinished backfills, a day at a time (each table of the day), until they are
 * done or the time is up. The projects take turns, one day each, the one that moved least recently
 * first, so a large project does not hold back the others. After each day it saves the day it does
 * next, so a stopped backfill goes on from there.
 */
export async function runBackfills(
  client: ClickHouseClient,
  db: CopyDb,
  options: { timeBudgetMs?: number; now?: () => number; projectId?: string } = {},
): Promise<BackfillRun> {
  const now = options.now ?? Date.now;
  const started = now();
  const budget = options.timeBudgetMs ?? COPY_STEP_BUDGET_MS;
  const run: BackfillRun = { projects: 0, days: 0, copied: 0, deleted: 0 };
  const pending = await db
    .select()
    .from(telemetryBackfills)
    .where(
      and(
        isNotNull(telemetryBackfills.nextDay),
        options.projectId ? eq(telemetryBackfills.projectId, options.projectId) : undefined,
      ),
    )
    .orderBy(asc(telemetryBackfills.updatedAt));
  run.projects = pending.length;
  const turn = pending.map((backfill) => ({
    projectId: backfill.projectId,
    oldestDay: backfill.oldestDay,
    day: backfill.nextDay as string,
    rows: backfill.rowsCopied,
  }));
  let at = 0;
  while (turn.length > 0 && now() - started < budget) {
    at %= turn.length;
    const backfill = turn[at] as (typeof turn)[number];
    for (const table of copiedTables()) {
      const done = await backfillDay(client, db, table, backfill.projectId, backfill.day);
      backfill.rows += done.copied;
      run.copied += done.copied;
      run.deleted += done.deleted;
    }
    run.days += 1;
    const next = addDays(backfill.day, -1);
    const nextDay = next < backfill.oldestDay ? null : next;
    await db
      .update(telemetryBackfills)
      .set({
        nextDay,
        rowsCopied: backfill.rows,
        updatedAt: new Date(now()),
        finishedAt: nextDay ? null : new Date(now()),
      })
      .where(eq(telemetryBackfills.projectId, backfill.projectId));
    if (nextDay) {
      backfill.day = nextDay;
      at += 1;
    } else {
      turn.splice(at, 1);
    }
  }
  return run;
}

/** The projects whose backfill is not finished: the reconcile leaves their days to it. */
export async function unfinishedBackfills(db: CopyDb): Promise<Set<string>> {
  const rows = await db
    .select({ projectId: telemetryBackfills.projectId })
    .from(telemetryBackfills)
    .where(isNotNull(telemetryBackfills.nextDay));
  return new Set(rows.map((row) => row.projectId));
}
