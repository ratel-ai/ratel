import type { ClickHouseClient } from "@clickhouse/client";
import { eq, sql } from "drizzle-orm";
import { getConfig } from "@/config";
import { quoteIdentifier } from "@/lib/platform/clickhouse/migrate";
import { telemetryCopyRuns, telemetryProjectDeletes } from "@/lib/platform/clickhouse/schema";
import { getLogger } from "@/lib/platform/logger";
import { HELD_PROJECT_IDS } from "@/lib/platform/org-hold/sql";
import { addDays, backfillDay, dayOf, type TelemetryTable, telemetryTables } from "./backfill";
import { type CopyDb, selectRows } from "./write";

/**
 * The checks and deletes that keep ClickHouse equal to Postgres beside the dual write (ADR-0024):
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
  repaired: number;
};

type Log = (message: string, fields: Record<string, unknown>) => void;
const warn: Log = (message, fields) => logger.warn(fields, message);

async function pgCounts(
  db: CopyDb,
  table: TelemetryTable,
  projectId: string,
  from: string,
  to: string,
): Promise<Map<string, number>> {
  const rows = await selectRows<{ day: string; n: number }>(
    db,
    sql`select d.day::text as day, count(*)::int as n
      from (${table.pgDays(projectId, `${from}T00:00:00Z`, `${to}T00:00:00Z`)}) as d group by 1`,
  );
  return new Map(rows.map((row) => [row.day, Number(row.n)]));
}

async function chCounts(
  client: ClickHouseClient,
  table: TelemetryTable,
  projectId: string,
  from: string,
  to: string,
): Promise<Map<string, number>> {
  const result = await client.query({
    query: `SELECT toString(toDate(${quoteIdentifier(table.chDay)})) AS day, count() AS n
      FROM ${quoteIdentifier(table.copy.table)} FINAL
      WHERE project_id = {projectId:String}
        AND ${quoteIdentifier(table.chDay)} >= {from:DateTime64(6, 'UTC')}
        AND ${quoteIdentifier(table.chDay)} < {to:DateTime64(6, 'UTC')}
      GROUP BY day`,
    query_params: { projectId, from: `${from} 00:00:00`, to: `${to} 00:00:00` },
    format: "JSONEachRow",
  });
  const rows = (await result.json()) as { day: string; n: string | number }[];
  return new Map(rows.map((row) => [row.day, Number(row.n)]));
}

/**
 * Compares the counts per day of each project in `[from, to)` (UTC days) for each table the
 * reconcile checks. Each difference is logged (`clickhouse_reconcile_difference`) and its
 * project-day backfilled again. Equal stores log nothing.
 */
export async function reconcile(
  client: ClickHouseClient,
  db: CopyDb,
  options: { from: string; to: string; projectIds?: readonly string[]; log?: Log },
): Promise<ReconcileResult> {
  const log = options.log ?? warn;
  const projectIds =
    options.projectIds ??
    (await selectRows<{ id: string }>(db, sql`select id::text as id from projects`)).map(
      (row) => row.id,
    );
  const result: ReconcileResult = { projects: projectIds.length, differences: [], repaired: 0 };
  for (const projectId of projectIds) {
    for (const table of telemetryTables().filter((candidate) => candidate.reconcile)) {
      const pg = await pgCounts(db, table, projectId, options.from, options.to);
      const ch = await chCounts(client, table, projectId, options.from, options.to);
      for (const day of new Set([...pg.keys(), ...ch.keys()])) {
        const postgres = pg.get(day) ?? 0;
        const clickhouse = ch.get(day) ?? 0;
        if (postgres === clickhouse) continue;
        const difference = { projectId, table: table.copy.table, day, postgres, clickhouse };
        log("clickhouse_reconcile_difference", difference);
        result.differences.push(difference);
        await backfillDay(client, db, table, projectId, day);
        result.repaired += 1;
      }
    }
  }
  return result;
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
 * The reconciles that are due: each hour the last two days, each day every day. Returns what each
 * found, or undefined when none was due.
 */
export async function reconcileDue(
  client: ClickHouseClient,
  db: CopyDb,
  now: number = Date.now(),
): Promise<Record<string, unknown> | undefined> {
  const to = addDays(dayOf(now), 1);
  const out: Record<string, unknown> = {};
  for (const [name, everyMs, from] of [
    ["reconcile_recent", HOUR_MS, addDays(dayOf(now), -1)],
    ["reconcile_all", DAY_MS, "1970-01-01"],
  ] as const) {
    if (!(await due(db, name, everyMs, now))) continue;
    const result = await reconcile(client, db, { from, to });
    await recordRun(db, name, now, {
      projects: result.projects,
      repaired: result.repaired,
      differences: result.differences.slice(0, 100),
    });
    out[name === "reconcile_recent" ? "reconcileRecentDifferences" : "reconcileAllDifferences"] =
      result.differences.length;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function onCluster(): string {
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
    out[table.copy.table] = 1;
  }
  return out;
}

/** Deletes the ClickHouse rows of each project deleted in Postgres; returns how many projects. */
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
    await db
      .delete(telemetryProjectDeletes)
      .where(eq(telemetryProjectDeletes.projectId, projectId));
  }
  return removed.length;
}
