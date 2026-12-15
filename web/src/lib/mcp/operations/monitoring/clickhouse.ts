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
import {
  type CopyBackState,
  copyBackState,
  startCopyBack,
} from "@/lib/platform/clickhouse/copy-back";
import { checkClickHouseMigrations } from "@/lib/platform/clickhouse/readiness";
import {
  clickHouseReadiness,
  journalsReady,
  RQL_JOURNAL_TABLE,
  TELEMETRY_JOURNAL,
} from "@/lib/platform/clickhouse/readiness-state";
import { lastRuns } from "@/lib/platform/clickhouse/reconcile";
import { type CopyDb, selectRows } from "@/lib/platform/clickhouse/write";
import { getDb } from "@/lib/platform/db/client";
// The RQL views' folder, for the migration check.
import "@/lib/synthesis/rql/clickhouse/migrate";
import "@/lib/synthesis/traces/clickhouse-write";
import "@/lib/views/scorers/clickhouse-write";

/**
 * The operator's view of the telemetry in ClickHouse (ADR-0025): the writes that failed, the
 * backfill and the last reconcile, and a backfill of a project. Assembled only with a ClickHouse
 * URL.
 */

export type ClickHouseOpsDeps = { db: () => CopyDb };
const defaultDeps: ClickHouseOpsDeps = { db: () => getDb() };

async function client() {
  const shared = await clickHouse();
  if (!shared) throw new McpOperationError("unavailable", "This deployment has no ClickHouse.");
  return shared;
}

/** The ClickHouse writes that failed after their tries, per table, of all projects. */
async function failedWrites(db: CopyDb) {
  return selectRows<{
    table: string;
    failures: string;
    rows: string;
    last_failed_at: string;
    last_error: string;
  }>(
    db,
    sql`select table_name as table, failures::text, rows::text,
        to_char(last_failed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as last_failed_at,
        last_error
      from telemetry_write_failures order by table_name`,
  );
}

/**
 * Whether the ClickHouse migrations are complete, by the last check of this process (checked now
 * when it has none or it is not ready): the files each journal lacks, and a journal that could not
 * be read. Not ready means no dual write, no backfill, and RQL on Postgres.
 */
async function migrationStatus() {
  let readiness = clickHouseReadiness();
  const journals = [TELEMETRY_JOURNAL, RQL_JOURNAL_TABLE];
  if (!journalsReady(readiness, journals)) readiness = await checkClickHouseMigrations();
  const found = readiness?.journals ?? [];
  return {
    ready: journalsReady(readiness, journals),
    checkedAt: readiness ? new Date(readiness.checkedAt).toISOString() : null,
    missing: found.flatMap((journal) =>
      journal.error ? [] : journal.missing.map((file) => ({ journal: journal.journal, file })),
    ),
    errors: found.flatMap((journal) =>
      journal.error ? [{ journal: journal.journal, error: journal.error }] : [],
    ),
  };
}

export function clickHouseOperations(deps: ClickHouseOpsDeps = defaultDeps): McpOperation[] {
  return [
    defineOperation({
      id: "get_clickhouse_sync_status",
      domain: "observability",
      title: "Get the ClickHouse sync status",
      description:
        "Whether the telemetry in ClickHouse matches Postgres: whether the ClickHouse migrations are complete (the files each journal lacks; until they are, nothing is written to ClickHouse and RQL runs on Postgres), the ClickHouse writes that failed per table (of all projects: count, rows, last failure and its error; Postgres kept those rows), the project's backfill (the day it does next, rows copied, done or not), and the last reconcile runs with the project's count differences. A failed write of a change to a stored row is not a count difference: backfill_project_telemetry repairs it.",
      keywords: ["clickhouse write failures", "sync status", "backfill progress", "reconcile"],
      scope: "project",
      mutates: false,
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        const db = deps.db();
        const runs = await lastRuns(db);
        return {
          data: {
            migrations: await migrationStatus(),
            failedWrites: (await failedWrites(db)).map((row) => ({
              table: row.table,
              failures: Number(row.failures),
              rows: Number(row.rows),
              lastFailedAt: row.last_failed_at,
              lastError: row.last_error,
            })),
            backfill: await backfillState(db, ctx.projectId),
            copyBack: await copyBackState(db, ctx.projectId),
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
        "Copy the project's telemetry from Postgres to ClickHouse again, day by day from today back to its oldest day: it adds what ClickHouse lacks, writes changed rows again and deletes what Postgres no longer has. It runs in the background, a part each minute, and is safe while new telemetry is written. A backfill that runs starts again from today. get_clickhouse_sync_status shows its progress.",
      keywords: ["resync telemetry", "repair clickhouse", "backfill clickhouse"],
      scope: "project",
      mutates: true,
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        const migrations = await migrationStatus();
        if (!migrations.ready) {
          throw new McpOperationError(
            "unavailable",
            `The ClickHouse migrations are not complete (${migrations.missing.map((m) => m.file).join(", ") || migrations.errors.map((e) => e.error).join("; ")}); the app does not use ClickHouse until they are.`,
          );
        }
        const state = await startBackfill(await client(), deps.db(), ctx.projectId);
        return {
          data: state,
          hint: "It runs a part each minute; read its progress with get_clickhouse_sync_status.",
        };
      },
    }),
    defineOperation({
      id: "copy_back_project_telemetry",
      domain: "writes",
      title: "Copy the project's trace data from ClickHouse back to Postgres",
      description:
        "The way back from ClickHouse as the only store: copy the project's rows of spans, logs, traces, scores, trace events and their hits from ClickHouse to Postgres for the UTC days fromDay to toDay (both included, 400 days at most). It upserts the live version of each row; a row Postgres has with the same values is left as it is, so a second run changes nothing, and it never deletes a Postgres row. Turn the setting telemetry.clickhouse.only off first, so new rows go to both stores again. It runs in the background, a day each minute, newest first; a copy that runs starts again with the new range. This operation and get_clickhouse_sync_status report its progress and the rows read and written per table.",
      keywords: ["copy back", "clickhouse to postgres", "way back", "restore postgres telemetry"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        fromDay: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .describe("The first UTC day, YYYY-MM-DD."),
        toDay: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .describe("The last UTC day, YYYY-MM-DD."),
      }),
      async execute(ctx, params) {
        await client();
        let state: CopyBackState;
        try {
          state = await startCopyBack(deps.db(), ctx.projectId, params.fromDay, params.toDay);
        } catch (error) {
          throw new McpOperationError(
            "invalid_params",
            error instanceof Error ? error.message : String(error),
          );
        }
        return {
          data: state,
          hint: "It copies a day each minute; read its progress with get_clickhouse_sync_status (copyBack).",
        };
      },
    }),
  ];
}
