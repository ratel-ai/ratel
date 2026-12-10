import { sql } from "drizzle-orm";
import { z } from "zod";
import "@/lib/ingest/otlp/clickhouse-write";
import "@/lib/ingest/trace-events/clickhouse-write";
import "@/lib/ledger/turns/clickhouse-write";
import { McpOperationError } from "@/lib/mcp/errors";
import { projectScoped } from "@/lib/mcp/operations/params";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { backfillState, startBackfill } from "@/lib/platform/clickhouse/backfill";
import { clickHouse } from "@/lib/platform/clickhouse/client";
import { lastRuns } from "@/lib/platform/clickhouse/reconcile";
import { type CopyDb, selectRows } from "@/lib/platform/clickhouse/write";
import { getDb } from "@/lib/platform/db/client";
import "@/lib/synthesis/traces/clickhouse-write";
import "@/lib/views/scorers/clickhouse-write";

/**
 * The operator's view of the ClickHouse copy (ADR-0024): what waits to be copied, the backfill and
 * the last reconcile, and a backfill of a project. Assembled only with a ClickHouse URL.
 */

export type ClickHouseOpsDeps = { db: () => CopyDb };
const defaultDeps: ClickHouseOpsDeps = { db: () => getDb() };

async function client() {
  const shared = await clickHouse();
  if (!shared) throw new McpOperationError("unavailable", "This deployment has no ClickHouse.");
  return shared;
}

/** The project's marks waiting per table, with the age of the oldest; the copy did not write them yet. */
async function pending(db: CopyDb, projectId: string) {
  return selectRows<{ table: string; rows: number; oldest_ms: number }>(
    db,
    sql`select table_name as table, count(*)::int as rows,
        (extract(epoch from now() - min(changed_at)) * 1000)::int8 as oldest_ms
      from telemetry_outbox where project_id = ${projectId}::uuid group by table_name order by 1`,
  );
}

export function clickHouseOperations(deps: ClickHouseOpsDeps = defaultDeps): McpOperation[] {
  return [
    defineOperation({
      id: "get_clickhouse_sync_status",
      domain: "observability",
      title: "Get the ClickHouse copy status",
      description:
        "How far the project's telemetry in ClickHouse is behind Postgres: the changed rows each table still waits to copy (a failed copy leaves them waiting) and the age of the oldest, the project's backfill (the day it does next, rows copied, done or not), and the last reconcile runs with the project's count differences. backfill_project_telemetry starts a backfill.",
      keywords: ["clickhouse lag", "copy status", "sync status", "backfill progress", "reconcile"],
      scope: "project",
      mutates: false,
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        const db = deps.db();
        const runs = await lastRuns(db);
        return {
          data: {
            pending: (await pending(db, ctx.projectId)).map((row) => ({
              table: row.table,
              rows: Number(row.rows),
              oldestMs: Number(row.oldest_ms),
            })),
            backfill: await backfillState(db, ctx.projectId),
            reconcile: runs
              .filter((run) => run.name.startsWith("reconcile"))
              .map((run) => ({
                name: run.name,
                ranAt: run.ranAt.toISOString(),
                differences: (
                  (run.result.differences as { projectId: string }[] | undefined) ?? []
                ).filter((difference) => difference.projectId === ctx.projectId),
              })),
          },
        };
      },
    }),
    defineOperation({
      id: "backfill_project_telemetry",
      domain: "writes",
      title: "Backfill the project's telemetry to ClickHouse",
      description:
        "Copy the project's telemetry from Postgres to ClickHouse again, day by day from today back to its oldest day: it adds what ClickHouse lacks, writes changed rows again and deletes what Postgres no longer has. It runs in the background, a part each minute, and is safe while new telemetry arrives. A backfill that runs starts again from today. get_clickhouse_sync_status shows its progress.",
      keywords: ["resync telemetry", "repair clickhouse", "backfill clickhouse"],
      scope: "project",
      mutates: true,
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        const state = await startBackfill(await client(), deps.db(), ctx.projectId);
        return {
          data: state,
          hint: "It runs a part each minute; read its progress with get_clickhouse_sync_status.",
        };
      },
    }),
  ];
}
