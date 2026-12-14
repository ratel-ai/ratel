import type { ClickHouseClient } from "@clickhouse/client";
import { and, eq, like, sql } from "drizzle-orm";
import { addDays, dayOf } from "@/lib/platform/clickhouse/backfill";
import { quoteIdentifier } from "@/lib/platform/clickhouse/migrate";
import { telemetryCopyRuns } from "@/lib/platform/clickhouse/schema";
import { type CopyDb, selectRows } from "@/lib/platform/clickhouse/write";

/**
 * The way back from ClickHouse as the only store (decision only-failure-rules, rule 4): the reverse
 * of the backfill. For one project and a range of UTC days, it reads the live version of each row
 * of the six tables of decision events-move from ClickHouse (`FINAL`, not deleted) and upserts it
 * into its Postgres table. A row Postgres holds already with the same values is left as it is, so
 * a second run changes nothing. It never deletes a Postgres row.
 *
 * It runs as a job, like the backfill: `startCopyBack` saves its state in `telemetry_copy_runs`
 * (row `copy_back:<project id>`), and the drain step `clickhouse_copy_back` (`register.ts`) copies
 * a day at a time, newest day first, until it is done. Run it with the setting
 * `telemetry.clickhouse.only` off: the dual write then keeps the new rows in both stores, and the
 * copy fills the days before. After it, the reconcile shows no difference for the range.
 *
 * What does not come back as it was: `properties` of a span or a trace is a `Map(String, String)`
 * in ClickHouse, so a value that was a number or a boolean in Postgres comes back as its JSON text.
 */

/** One table of the copy: its ClickHouse table, its Postgres table and how a row maps. */
type CopyBackTable = {
  table: string;
  pgTable: string;
  /** The ClickHouse time column whose UTC day the copy goes by, as the backfill. */
  chDay: string;
  /** The Postgres primary key: the conflict target of the upsert. */
  primaryKey: readonly string[];
  /** A unique ClickHouse expression of a row, in the order the copy reads them. */
  pageKey: string;
  /** Postgres columns read from another ClickHouse column (`attributes` from its JSON text). */
  from?: Readonly<Record<string, string>>;
  /** A condition on the rows `r` to write: a row whose parent Postgres lacks is left out. */
  where?: string;
};

/**
 * The six tables, in the order a day copies them: `trace_events` before its hits (their foreign
 * key). A score whose scorer was deleted in Postgres is not copied (its foreign key).
 */
export const COPY_BACK_TABLES: readonly CopyBackTable[] = [
  {
    table: "spans",
    pgTable: "otel_spans",
    chDay: "started_at",
    primaryKey: ["id"],
    pageKey: "id",
    from: { attributes: "attributes_json" },
  },
  {
    table: "logs",
    pgTable: "otel_logs",
    chDay: "occurred_at",
    primaryKey: ["id"],
    pageKey: "id",
    from: { attributes: "attributes_json" },
  },
  {
    table: "traces",
    pgTable: "otel_trace_summaries",
    chDay: "started_at",
    primaryKey: ["project_id", "trace_id"],
    pageKey: "trace_id",
  },
  {
    table: "scores",
    pgTable: "trace_scores",
    chDay: "trace_started_at",
    primaryKey: ["scorer_id", "trace_id"],
    pageKey: "concat(toString(scorer_id), ':', trace_id)",
    where: "exists (select 1 from trace_scorers c where c.id = r.scorer_id)",
  },
  {
    table: "trace_events",
    pgTable: "trace_events",
    chDay: "event_time",
    primaryKey: ["id"],
    pageKey: "id",
  },
  {
    table: "trace_event_hits",
    pgTable: "trace_event_hits",
    chDay: "event_time",
    primaryKey: ["id"],
    pageKey: "id",
    where:
      "exists (select 1 from trace_events e where e.project_id = r.project_id and e.id = r.trace_event_id)",
  },
];

/** Rows per ClickHouse read and per Postgres upsert. */
const PAGE = 1_000;
/** The most days one copy covers. */
export const COPY_BACK_MAX_DAYS = 400;
const NAME_PREFIX = "copy_back:";

/** A Postgres column: its name and `information_schema` type. */
type PgColumn = { name: string; type: string };
const columnsOf = new Map<string, PgColumn[]>();

async function pgColumns(db: CopyDb, pgTable: string): Promise<PgColumn[]> {
  const kept = columnsOf.get(pgTable);
  if (kept) return kept;
  const rows = await selectRows<{ name: string; type: string }>(
    db,
    sql`select column_name as name, data_type as type from information_schema.columns
      where table_schema = current_schema() and table_name = ${pgTable}
        and is_generated = 'NEVER'
      order by ordinal_position`,
  );
  columnsOf.set(pgTable, rows);
  return rows;
}

/** A ClickHouse `DateTime64` text (`YYYY-MM-DD HH:MM:SS.ffffff`, UTC) as an ISO time. */
function isoTime(value: string): string {
  return `${value.replace(" ", "T")}Z`;
}

/** A ClickHouse value as its Postgres column takes it through `jsonb_populate_recordset`. */
function pgValue(value: unknown, type: string): unknown {
  if (value === null || value === undefined) return null;
  if (type.startsWith("timestamp")) return isoTime(String(value));
  if (type === "jsonb" || type === "json") {
    return typeof value === "string" ? JSON.parse(value) : value;
  }
  if (type === "boolean") return value === true || value === 1 || value === "1" || value === "true";
  return value;
}

/** A ClickHouse row in the shape of its Postgres row: the Postgres columns it has. */
function pgRow(
  row: Record<string, unknown>,
  columns: readonly PgColumn[],
  table: CopyBackTable,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const column of columns) {
    const other = table.from?.[column.name];
    // A row written before its JSON text column existed has it empty: its map stands in.
    const source = other && row[other] !== "" && row[other] != null ? other : column.name;
    if (!Object.hasOwn(row, source)) continue;
    out[column.name] = pgValue(row[source], column.type);
  }
  return out;
}

/** One page of a day's live ClickHouse rows, after the page key `after`. */
async function readPage(
  client: ClickHouseClient,
  table: CopyBackTable,
  projectId: string,
  day: string,
  after: string,
): Promise<Record<string, unknown>[]> {
  const time = quoteIdentifier(table.chDay);
  const result = await client.query({
    query: `SELECT *, toString(${table.pageKey}) AS _page
      FROM ${quoteIdentifier(table.table)} FINAL
      WHERE project_id = {projectId:String} AND is_deleted = 0
        AND ${time} >= {from:DateTime64(6, 'UTC')} AND ${time} < {to:DateTime64(6, 'UTC')}
        AND toString(${table.pageKey}) > {after:String}
      ORDER BY _page
      LIMIT {limit:UInt32}`,
    query_params: {
      projectId,
      from: `${day} 00:00:00`,
      to: `${addDays(day, 1)} 00:00:00`,
      after,
      limit: PAGE,
    },
    format: "JSONEachRow",
    // Exact text for the numbers Postgres stores as numeric or bigint.
    clickhouse_settings: {
      output_format_json_quote_decimals: 1,
      output_format_json_quote_64bit_integers: 1,
    },
  });
  return (await result.json()) as Record<string, unknown>[];
}

/**
 * Upserts rows into the Postgres table: a new key is inserted, a key with other values updated,
 * a key with the same values left as it is. Returns the rows it inserted or changed.
 */
async function upsert(
  db: CopyDb,
  table: CopyBackTable,
  columns: readonly PgColumn[],
  rows: readonly Record<string, unknown>[],
): Promise<number> {
  if (rows.length === 0) return 0;
  const present = new Set(rows.flatMap((row) => Object.keys(row)));
  const names = columns.map((column) => column.name).filter((name) => present.has(name));
  const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
  const list = names.map(quote).join(", ");
  const updated = names.filter((name) => !table.primaryKey.includes(name));
  const target = quote(table.pgTable);
  const changed = await selectRows<{ n: number }>(
    db,
    sql`with r as (
        select * from jsonb_populate_recordset(null::${sql.raw(target)}, ${JSON.stringify(rows)}::jsonb)
      ), written as (
        insert into ${sql.raw(target)} as t (${sql.raw(list)})
        select ${sql.raw(names.map((name) => `r.${quote(name)}`).join(", "))} from r
        ${sql.raw(table.where ? `where ${table.where}` : "")}
        on conflict (${sql.raw(table.primaryKey.map(quote).join(", "))}) do update
          set ${sql.raw(updated.map((name) => `${quote(name)} = excluded.${quote(name)}`).join(", "))}
          where (${sql.raw(updated.map((name) => `t.${quote(name)}`).join(", "))})
            is distinct from (${sql.raw(updated.map((name) => `excluded.${quote(name)}`).join(", "))})
        returning 1
      )
      select count(*)::int as n from written`,
  );
  return Number(changed[0]?.n ?? 0);
}

/** What one day, or a whole copy, read from ClickHouse and wrote to Postgres, per table. */
export type CopyBackCounts = Record<string, { read: number; written: number }>;

function emptyCounts(): CopyBackCounts {
  return Object.fromEntries(COPY_BACK_TABLES.map((t) => [t.table, { read: 0, written: 0 }]));
}

/** Copies one UTC day of the project's six tables from ClickHouse to Postgres. */
export async function copyBackDay(
  client: ClickHouseClient,
  db: CopyDb,
  projectId: string,
  day: string,
): Promise<CopyBackCounts> {
  const counts = emptyCounts();
  for (const table of COPY_BACK_TABLES) {
    const columns = await pgColumns(db, table.pgTable);
    let after = "";
    for (;;) {
      const page = await readPage(client, table, projectId, day, after);
      if (page.length === 0) break;
      const count = counts[table.table] as { read: number; written: number };
      count.read += page.length;
      count.written += await upsert(
        db,
        table,
        columns,
        page.map((row) => pgRow(row, columns, table)),
      );
      if (page.length < PAGE) break;
      after = String(page[page.length - 1]?._page);
    }
  }
  return counts;
}

/** The state of a project's copy back, kept in the `result` of its `telemetry_copy_runs` row. */
export type CopyBackState = {
  projectId: string;
  /** The oldest and the newest UTC day of the range, both copied. */
  fromDay: string;
  toDay: string;
  /** The day it copies next, newest first; null when it is done. */
  nextDay: string | null;
  daysDone: number;
  daysTotal: number;
  counts: CopyBackCounts;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
};

const nameOf = (projectId: string) => `${NAME_PREFIX}${projectId}`;

async function save(db: CopyDb, state: CopyBackState, now: number): Promise<void> {
  const result = state as unknown as Record<string, unknown>;
  await db
    .insert(telemetryCopyRuns)
    .values({ name: nameOf(state.projectId), ranAt: new Date(now), result })
    .onConflictDoUpdate({ target: telemetryCopyRuns.name, set: { ranAt: new Date(now), result } });
}

/**
 * Starts the copy of a project's days `[fromDay, toDay]` (UTC, both included) from ClickHouse to
 * Postgres. A copy of the project that runs already starts again with this range.
 */
export async function startCopyBack(
  db: CopyDb,
  projectId: string,
  fromDay: string,
  toDay: string,
  now: number = Date.now(),
): Promise<CopyBackState> {
  const isDay = (day: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(day) && dayOf(Date.parse(`${day}T00:00:00Z`)) === day;
  if (!isDay(fromDay) || !isDay(toDay)) throw new Error("A day is YYYY-MM-DD.");
  if (fromDay > toDay) throw new Error("The first day is after the last day.");
  const daysTotal = Math.round((Date.parse(toDay) - Date.parse(fromDay)) / 86_400_000) + 1;
  if (daysTotal > COPY_BACK_MAX_DAYS)
    throw new Error(`One copy covers ${COPY_BACK_MAX_DAYS} days at most.`);
  const at = new Date(now).toISOString();
  const state: CopyBackState = {
    projectId,
    fromDay,
    toDay,
    nextDay: toDay,
    daysDone: 0,
    daysTotal,
    counts: emptyCounts(),
    startedAt: at,
    updatedAt: at,
    finishedAt: null,
  };
  await save(db, state, now);
  return state;
}

export async function copyBackState(db: CopyDb, projectId: string): Promise<CopyBackState | null> {
  const [row] = await db
    .select({ result: telemetryCopyRuns.result })
    .from(telemetryCopyRuns)
    .where(eq(telemetryCopyRuns.name, nameOf(projectId)));
  return (row?.result as CopyBackState | undefined) ?? null;
}

export type CopyBackRun = { projects: number; days: number; written: number };

/**
 * Goes on with the unfinished copies back, a day at a time (the six tables of the day), until they
 * are done or the time is up. The projects take turns, one day each. After each day it saves the
 * counts and the day it does next, so a stopped copy goes on from there.
 */
export async function runCopyBacks(
  client: ClickHouseClient,
  db: CopyDb,
  options: { timeBudgetMs?: number; now?: () => number; projectId?: string } = {},
): Promise<CopyBackRun> {
  const now = options.now ?? Date.now;
  const started = now();
  const budget = options.timeBudgetMs ?? 20_000;
  const rows = await db
    .select({ result: telemetryCopyRuns.result })
    .from(telemetryCopyRuns)
    .where(
      and(
        like(telemetryCopyRuns.name, `${NAME_PREFIX}%`),
        options.projectId ? eq(telemetryCopyRuns.name, nameOf(options.projectId)) : undefined,
      ),
    );
  const turn = rows
    .map((row) => row.result as CopyBackState)
    .filter((state) => state.nextDay !== null)
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  const run: CopyBackRun = { projects: turn.length, days: 0, written: 0 };
  let at = 0;
  while (turn.length > 0 && now() - started < budget) {
    at %= turn.length;
    const state = turn[at] as CopyBackState;
    const day = state.nextDay as string;
    const done = await copyBackDay(client, db, state.projectId, day);
    for (const [table, count] of Object.entries(done)) {
      const total = state.counts[table] ?? { read: 0, written: 0 };
      total.read += count.read;
      total.written += count.written;
      state.counts[table] = total;
      run.written += count.written;
    }
    run.days += 1;
    const next = addDays(day, -1);
    state.nextDay = next < state.fromDay ? null : next;
    state.daysDone += 1;
    state.updatedAt = new Date(now()).toISOString();
    state.finishedAt = state.nextDay ? null : state.updatedAt;
    await save(db, state, now());
    if (state.nextDay) at += 1;
    else turn.splice(at, 1);
  }
  return run;
}
