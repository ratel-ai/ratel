import { sql } from "drizzle-orm";
import { z } from "zod";
import "@/lib/ingest/otlp/clickhouse-write";
import "@/lib/ingest/trace-events/clickhouse-write";
import "@/lib/ledger/turns/clickhouse-write";
import { projectScoped } from "@/lib/mcp/operations/params";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { clickHouse } from "@/lib/platform/clickhouse/client";
import { checkClickHouseMigrations } from "@/lib/platform/clickhouse/readiness";
import {
  clickHouseReadiness,
  journalsReady,
  RQL_JOURNAL_TABLE,
  TELEMETRY_JOURNAL,
} from "@/lib/platform/clickhouse/readiness-state";
import { type CopyDb, selectRows } from "@/lib/platform/clickhouse/write";
import { getDb } from "@/lib/platform/db/client";
// The RQL views' folder, for the migration check.
import "@/lib/synthesis/rql/clickhouse/migrate";
import "@/lib/synthesis/traces/clickhouse-write";
import "@/lib/views/scorers/clickhouse-write";

/**
 * The operator's view of the telemetry in ClickHouse (ADR-0025): whether its migrations are
 * complete, and the writes that failed.
 */

export type ClickHouseOpsDeps = { db: () => CopyDb };
const defaultDeps: ClickHouseOpsDeps = { db: () => getDb() };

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
 * be read. Not ready means no ClickHouse write: a batch of trace data fails and is tried again.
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
        "The state of the telemetry in ClickHouse, the store of the trace data: whether the ClickHouse migrations are complete (the files each journal lacks; until they are, nothing is written to ClickHouse and ingest batches fail and are tried again), and the ClickHouse writes that failed per table (of all projects: count, rows, last failure and its error). A failed write of trace data failed its batch, which the queue tried again.",
      keywords: ["clickhouse write failures", "sync status", "clickhouse migrations"],
      scope: "project",
      mutates: false,
      contentAccess: "required",
      params: z.object({ ...projectScoped }),
      async execute() {
        const db = deps.db();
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
          },
        };
      },
    }),
  ];
}
