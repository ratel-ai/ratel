import type { ClickHouseClient } from "@clickhouse/client";
import { eq, lte, sql } from "drizzle-orm";
import { getConfig } from "@/config";
import { deleteAgentRunRollup } from "@/lib/platform/clickhouse/agent-run-rollup";
import { quoteIdentifier } from "@/lib/platform/clickhouse/migrate";
import { telemetryCopyRuns, telemetryProjectDeletes } from "@/lib/platform/clickhouse/schema";
import { getLogger } from "@/lib/platform/logger";
import { HELD_PROJECT_IDS } from "@/lib/platform/org-hold/sql";
import {
  addDays,
  backfillDay,
  COPY_STEP_BUDGET_MS,
  copiedTables,
  dayOf,
  startBackfill,
  type TelemetryTable,
  telemetryTables,
  unfinishedBackfills,
} from "./backfill";
import { type CopyDb, selectRows } from "./write";

/**
 * The checks and deletes that keep ClickHouse equal to Postgres beside the dual write (ADR-0025):
 * the reconcile compares counts per project and day and backfills a day that differs; the
 * retention repeats the Postgres prunes; a deleted project's rows are deleted.
 */

const logger = getLogger("clickhouse-write");

/** A day whose count differs between the stores. */
export type CountDifference = {
  projectId: string;
  table: string;
  day: string;
  postgres: number;
  clickhouse: number;
};

export type ReconcileResult = {
  projects: number;
  differences: CountDifference[];
  /** The project-days repaired at once. */
  repaired: number;
  /** The projects whose repair went to a backfill, as the time was up. */
  backfillsStarted: string[];
};

type Log = (message: string, fields: Record<string, unknown>) => void;
const warn: Log = (message, fields) => logger.warn(fields, message);

/**
 * How long the reconcile waits for a row to settle: it compares only rows received earlier (on a
 * table with `receivedColumn`). The dual write lands within seconds; a project that sends data all
 * the time has rows arriving while the two stores are counted.
 */
export const RECONCILE_SETTLE_MS = 5 * 60_000;

/** A time as ClickHouse `DateTime64(6, 'UTC')` text and as a Postgres timestamp. */
function cutoffText(time: number): string {
  return new Date(time).toISOString().replace("T", " ").replace("Z", "");
}

/**
 * The Postgres counts per day. A table with `pgNextDay` is counted one day per statement, only
 * on the days that have rows: one count of a large project's whole history passed the statement
 * timeout (production, 2026-12-12). Another table is counted in one statement.
 */
async function pgCounts(
  db: CopyDb,
  table: TelemetryTable,
  projectId: string,
  from: string,
  to: string,
  cutoff: number,
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const count = async (start: string, end: string) => {
    for (const [day, n] of await pgCount(db, table, projectId, start, end, cutoff)) {
      counts.set(day, n);
    }
  };
  if (!table.pgNextDay) {
    await count(from, to);
    return counts;
  }
  for (let start = from; start < to; ) {
    const [next] = await selectRows<{ day: string | null }>(
      db,
      table.pgNextDay(projectId, `${start}T00:00:00Z`, `${to}T00:00:00Z`),
    );
    if (!next?.day) break;
    start = addDays(next.day, 1);
    await count(next.day, start);
  }
  return counts;
}

/** One statement: the counts per day of the rows in `[from, to)` received before `cutoff`. */
async function pgCount(
  db: CopyDb,
  table: TelemetryTable,
  projectId: string,
  from: string,
  to: string,
  cutoff: number,
): Promise<Map<string, number>> {
  const settled = table.receivedColumn
    ? sql`where d.received < ${new Date(cutoff).toISOString()}::timestamptz`
    : sql``;
  const rows = await selectRows<{ day: string; n: number }>(
    db,
    sql`select d.day::text as day, count(*)::int as n
      from (${table.pgDays(projectId, `${from}T00:00:00Z`, `${to}T00:00:00Z`)}) as d ${settled}
      group by 1`,
  );
  return new Map(rows.map((row) => [row.day, Number(row.n)]));
}

async function chCounts(
  client: ClickHouseClient,
  table: TelemetryTable,
  projectId: string,
  from: string,
  to: string,
  cutoff: number,
): Promise<Map<string, number>> {
  const settled = table.receivedColumn
    ? `AND ${quoteIdentifier(table.receivedColumn)} < {cutoff:DateTime64(6, 'UTC')}`
    : "";
  const result = await client.query({
    query: `SELECT toString(toDate(${quoteIdentifier(table.chDay)})) AS day, count() AS n
      FROM ${quoteIdentifier(table.copy.table)} FINAL
      WHERE project_id = {projectId:String}
        AND ${quoteIdentifier(table.chDay)} >= {from:DateTime64(6, 'UTC')}
        AND ${quoteIdentifier(table.chDay)} < {to:DateTime64(6, 'UTC')}
        ${settled}
      GROUP BY day`,
    query_params: {
      projectId,
      from: `${from} 00:00:00`,
      to: `${to} 00:00:00`,
      cutoff: cutoffText(cutoff),
    },
    format: "JSONEachRow",
  });
  const rows = (await result.json()) as { day: string; n: string | number }[];
  return new Map(rows.map((row) => [row.day, Number(row.n)]));
}

/**
 * The counts per day of both stores: ClickHouse first. The dual write follows the Postgres commit,
 * so a row that arrives between the two counts is in the later one, Postgres, and never only in
 * ClickHouse.
 */
async function counts(
  client: ClickHouseClient,
  db: CopyDb,
  table: TelemetryTable,
  projectId: string,
  from: string,
  to: string,
  cutoff: number,
): Promise<{ pg: Map<string, number>; ch: Map<string, number> }> {
  const ch = await chCounts(client, table, projectId, from, to, cutoff);
  const pg = await pgCounts(db, table, projectId, from, to, cutoff);
  return { pg, ch };
}

/**
 * Compares the counts per day of each project in `[from, to)` (UTC days) for each table the
 * reconcile checks: ClickHouse first, then Postgres, only rows received more than
 * `RECONCILE_SETTLE_MS` ago where the table knows that time. A day that differs is counted once
 * more; a difference that is gone then (a dual write that landed) is none. Each difference is
 * logged (`clickhouse_reconcile_difference`). While the time
 * lasts, its project-day is backfilled again at once; after that, the project gets a backfill
 * (`startBackfill`), which the drains run a bounded step at a time. So a ClickHouse that lacks the
 * history (the first reconcile after it is turned on) cannot hold a drain for the whole copy.
 * A project whose backfill is not finished is left to it. Equal stores log nothing.
 */
export async function reconcile(
  client: ClickHouseClient,
  db: CopyDb,
  options: {
    from: string;
    to: string;
    projectIds?: readonly string[];
    log?: Log;
    timeBudgetMs?: number;
    now?: () => number;
  },
): Promise<ReconcileResult> {
  const log = options.log ?? warn;
  const now = options.now ?? Date.now;
  const started = now();
  const budget = options.timeBudgetMs ?? Number.POSITIVE_INFINITY;
  const { from, to } = options;
  const projectIds =
    options.projectIds ??
    (await selectRows<{ id: string }>(db, sql`select id::text as id from projects`)).map(
      (row) => row.id,
    );
  const backfilling = await unfinishedBackfills(db);
  const result: ReconcileResult = {
    projects: projectIds.length,
    differences: [],
    repaired: 0,
    backfillsStarted: [],
  };
  for (const projectId of projectIds) {
    if (backfilling.has(projectId)) continue;
    project: for (const table of copiedTables().filter((candidate) => candidate.reconcile)) {
      const cutoff = now() - RECONCILE_SETTLE_MS;
      const { pg, ch } = await counts(client, db, table, projectId, from, to, cutoff);
      for (const day of new Set([...pg.keys(), ...ch.keys()])) {
        if ((pg.get(day) ?? 0) === (ch.get(day) ?? 0)) continue;
        // Once more, for this day only: a write in flight at the first count has landed.
        const again = await counts(client, db, table, projectId, day, addDays(day, 1), cutoff);
        const postgres = again.pg.get(day) ?? 0;
        const clickhouse = again.ch.get(day) ?? 0;
        if (postgres === clickhouse) continue;
        const difference = { projectId, table: table.copy.table, day, postgres, clickhouse };
        log("clickhouse_reconcile_difference", difference);
        result.differences.push(difference);
        if (now() - started >= budget) {
          await startBackfill(client, db, projectId, now());
          result.backfillsStarted.push(projectId);
          break project;
        }
        await backfillDay(client, db, table, projectId, day);
        result.repaired += 1;
      }
    }
  }
  return result;
}

/**
 * Takes the job `name` when it last ran `everyMs` ago or more (or never): records the run at
 * `now` and returns true. One process takes it; another that checks at the same moment gets
 * false, so two workers never run the same reconcile at once.
 */
export async function claimRun(
  db: CopyDb,
  name: string,
  everyMs: number,
  now: number,
): Promise<boolean> {
  const taken = await db
    .insert(telemetryCopyRuns)
    .values({ name, ranAt: new Date(now), result: {} })
    .onConflictDoUpdate({
      target: telemetryCopyRuns.name,
      set: { ranAt: new Date(now) },
      setWhere: lte(telemetryCopyRuns.ranAt, new Date(now - everyMs)),
    })
    .returning({ name: telemetryCopyRuns.name });
  return taken.length > 0;
}

/** Whether the job `name` last ran more than `everyMs` ago (or never). */
export async function due(
  db: CopyDb,
  name: string,
  everyMs: number,
  now: number,
): Promise<boolean> {
  const [row] = await db
    .select({ ranAt: telemetryCopyRuns.ranAt })
    .from(telemetryCopyRuns)
    .where(eq(telemetryCopyRuns.name, name));
  return !row || now - row.ranAt.getTime() >= everyMs;
}

export async function recordRun(
  db: CopyDb,
  name: string,
  now: number,
  result: Record<string, unknown>,
): Promise<void> {
  await db
    .insert(telemetryCopyRuns)
    .values({ name, ranAt: new Date(now), result })
    .onConflictDoUpdate({
      target: telemetryCopyRuns.name,
      set: { ranAt: new Date(now), result },
    });
}

export async function lastRuns(
  db: CopyDb,
): Promise<{ name: string; ranAt: Date; result: Record<string, unknown> }[]> {
  return db.select().from(telemetryCopyRuns);
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * The reconciles that are due: each hour the last two days, each day every day. Each is claimed
 * first (`claimRun`), and repairs at once only for `timeBudgetMs`; the rest goes to backfills.
 * Returns what each found, or undefined when none was due.
 */
export async function reconcileDue(
  client: ClickHouseClient,
  db: CopyDb,
  options: { now?: () => number; timeBudgetMs?: number } = {},
): Promise<Record<string, unknown> | undefined> {
  const clock = options.now ?? Date.now;
  const now = clock();
  const to = addDays(dayOf(now), 1);
  const out: Record<string, unknown> = {};
  for (const [name, everyMs, from] of [
    ["reconcile_recent", HOUR_MS, addDays(dayOf(now), -1)],
    ["reconcile_all", DAY_MS, "1970-01-01"],
  ] as const) {
    if (!(await claimRun(db, name, everyMs, now))) continue;
    const result = await reconcile(client, db, {
      from,
      to,
      now: clock,
      // One budget for the step: what the first reconcile used, the second does not get.
      timeBudgetMs: (options.timeBudgetMs ?? COPY_STEP_BUDGET_MS) - (clock() - now),
    });
    await recordRun(db, name, now, {
      projects: result.projects,
      repaired: result.repaired,
      backfillsStarted: result.backfillsStarted,
      differences: result.differences.slice(0, 100),
    });
    out[name === "reconcile_recent" ? "reconcileRecentDifferences" : "reconcileAllDifferences"] =
      result.differences.length;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** The ` ON CLUSTER …` of the deployment's DDL and deletes, or empty. */
export function onCluster(): string {
  const cluster = getConfig().telemetry.clickhouse.cluster;
  return cluster ? ` ON CLUSTER ${quoteIdentifier(cluster)}` : "";
}

/**
 * The Postgres retention, repeated in ClickHouse once a day: per table, a `DELETE` of the rows
 * past its cutoff, outside the projects on hold. ClickHouse has no TTL for this, because a hold
 * must stop the deletes.
 */
export async function deleteExpired(
  client: ClickHouseClient,
  db: CopyDb,
  now: number = Date.now(),
): Promise<Record<string, number>> {
  const held = (
    await selectRows<{ id: string }>(
      db,
      sql`select h.project_id::text as id from ${HELD_PROJECT_IDS} as h (project_id)`,
    )
  ).map((row) => row.id);
  const out: Record<string, number> = {};
  for (const table of telemetryTables()) {
    if (!table.retention) continue;
    const cutoff = new Date(now - table.retention.days() * DAY_MS)
      .toISOString()
      .replace("T", " ")
      .replace("Z", "");
    await client.command({
      query: `DELETE FROM ${quoteIdentifier(table.copy.table)}${onCluster()}
        WHERE ${quoteIdentifier(table.retention.column)} < {cutoff:DateTime64(6, 'UTC')}
          AND project_id NOT IN {held:Array(String)}
          ${table.retention.where ? `AND (${table.retention.where})` : ""}`,
      query_params: { cutoff, held },
    });
    try {
      await table.afterRetention?.(client, cutoff, held, onCluster());
    } catch (error) {
      // The upkeep of a derived table must not stop the retention of the next tables. The next
      // day's run does it again (its cutoff is later).
      logger.warn({
        event: "clickhouse_retention_upkeep_failed",
        table: table.copy.table,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    out[table.copy.table] = 1;
  }
  return out;
}

/**
 * Deletes the ClickHouse rows of each project deleted in Postgres, its agent run rollup too; returns
 * how many projects.
 */
export async function deleteRemovedProjects(client: ClickHouseClient, db: CopyDb): Promise<number> {
  const removed = await db.select().from(telemetryProjectDeletes);
  for (const { projectId } of removed) {
    for (const table of telemetryTables()) {
      await client.command({
        query: `DELETE FROM ${quoteIdentifier(table.copy.table)}${onCluster()}
          WHERE project_id = {projectId:String}`,
        query_params: { projectId },
      });
    }
    await deleteAgentRunRollup(client, projectId, onCluster());
    await db
      .delete(telemetryProjectDeletes)
      .where(eq(telemetryProjectDeletes.projectId, projectId));
  }
  return removed.length;
}
