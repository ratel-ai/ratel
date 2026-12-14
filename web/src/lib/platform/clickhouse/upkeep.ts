import type { ClickHouseClient } from "@clickhouse/client";
import { eq, sql } from "drizzle-orm";
import { getConfig } from "@/config";
import { deleteAgentRunRollup } from "@/lib/platform/clickhouse/agent-run-rollup";
import { quoteIdentifier } from "@/lib/platform/clickhouse/migrate";
import { telemetryCopyRuns, telemetryProjectDeletes } from "@/lib/platform/clickhouse/schema";
import { getLogger } from "@/lib/platform/logger";
import { HELD_PROJECT_IDS } from "@/lib/platform/org-hold/sql";
import { type CopyDb, selectRows } from "./write";

/**
 * The upkeep of the telemetry tables in ClickHouse (ADR-0025): the retention of each table, the
 * delete of a removed project's rows, and the record of each periodic run (`telemetry_copy_runs`).
 */

const logger = getLogger("clickhouse-upkeep");

/** A telemetry table as the retention and the delete of removed projects see it. */
export type TelemetryTable = {
  /** The ClickHouse table. */
  table: string;
  /**
   * The retention of the table: rows whose `column` is older than `days`, and that match `where`
   * (ClickHouse SQL), outside the projects on hold.
   */
  retention?: { column: string; days: () => number; where?: string };
  /**
   * What runs after this table's retention delete, with the cutoff (ClickHouse time text), the
   * held projects and the deployment's ` ON CLUSTER …` (or empty): the upkeep of a table derived
   * from it (the agent run rollup of `spans`), which a `DELETE` does not reach through its views.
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
  tables.set(table.table, table);
  return table;
}

export function telemetryTables(): TelemetryTable[] {
  return [...tables.values()];
}

const DAY_MS = 86_400_000;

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

/** The ` ON CLUSTER …` of the deployment's DDL and deletes, or empty. */
export function onCluster(): string {
  const cluster = getConfig().telemetry.clickhouse.cluster;
  return cluster ? ` ON CLUSTER ${quoteIdentifier(cluster)}` : "";
}

/**
 * The retention, once a day: per table, a `DELETE` of the rows past its cutoff, outside the
 * projects on hold. ClickHouse has no TTL for this, because a hold must stop the deletes.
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
      query: `DELETE FROM ${quoteIdentifier(table.table)}${onCluster()}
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
        table: table.table,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    out[table.table] = 1;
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
        query: `DELETE FROM ${quoteIdentifier(table.table)}${onCluster()}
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
