import type { ClickHouseClient } from "@clickhouse/client";
import { eq } from "drizzle-orm";
import type { DrainStep, Registration } from "@/lib/contracts/registry";
import { clickHouse } from "@/lib/platform/clickhouse/client";
import { clickHouseWritesEnabled } from "@/lib/platform/clickhouse/write";
import { getDb } from "@/lib/platform/db/client";
import { buildQueuedAgentRuns, coverWhenNoOldSpans, type RollupCursor } from "./agent-run-rollup";
import { runBackfills } from "./backfill";
import { deleteExpired, deleteRemovedProjects, due, reconcileDue, recordRun } from "./reconcile";
import { telemetryCopyRuns } from "./schema";
import type { CopyDb } from "./write";

const DAY_MS = 86_400_000;
/** The row of `telemetry_copy_runs` that holds the place of the rollup build in its queue. */
const ROLLUP_BUILD = "agent_run_rollup_build";

/**
 * A step that runs only with a ClickHouse URL, on the shared client and database. Each step is
 * idempotent (counts and compare-and-repair, copies by key, deletes of what is due), so a
 * short-lived connection failure gets one retry in the same tick.
 */
function step(
  name: string,
  run: (client: ClickHouseClient, db: CopyDb) => Promise<Record<string, unknown> | undefined>,
  retentionOnly = false,
): DrainStep {
  return {
    name,
    phase: "after",
    retryOnTransient: true,
    ...(retentionOnly ? { retentionOnly } : {}),
    run: async () => {
      if (!clickHouseWritesEnabled()) return undefined;
      const client = await clickHouse();
      if (!client) return undefined;
      return run(client, getDb());
    },
  };
}

/**
 * The periodic work beside the dual write to ClickHouse (ADR-0025): the rows of deleted projects,
 * the backfills that are not done, the reconciles that are due, the build of the agent run rollup
 * (ADR-0029), and once a day the retention.
 * Nothing runs without a ClickHouse URL.
 */
export const clickHouseRegistration: Registration = {
  drainSteps: [
    step("clickhouse_project_deletes", async (client, db) => ({
      clickHouseProjectsDeleted: await deleteRemovedProjects(client, db),
    })),
    step("clickhouse_backfill", async (client, db) => {
      const run = await runBackfills(client, db);
      return run.projects > 0
        ? { backfillDays: run.days, backfillCopied: run.copied, backfillDeleted: run.deleted }
        : undefined;
    }),
    step("clickhouse_reconcile", (client, db) => reconcileDue(client, db)),
    step("clickhouse_agent_run_rollup", async (client, db) => {
      const covered = await coverWhenNoOldSpans(client);
      const run = await buildQueuedAgentRuns(client, copyRunCursor(db, ROLLUP_BUILD));
      return run.statements > 0 || covered
        ? { agentRunRollupTraceDays: run.traceDays, agentRunRollupCovered: covered }
        : undefined;
    }),
    step(
      "clickhouse_retention",
      async (client, db) => {
        const now = Date.now();
        if (!(await due(db, "retention", DAY_MS, now))) return undefined;
        const tables = await deleteExpired(client, db, now);
        await recordRun(db, "retention", now, { tables: Object.keys(tables) });
        return { clickHouseRetentionTables: Object.keys(tables).length };
      },
      true,
    ),
  ],
};

/** A cursor kept in the `result` of a row of `telemetry_copy_runs`. */
export function copyRunCursor(db: CopyDb, name: string): RollupCursor {
  return {
    async read() {
      const [row] = await db
        .select({ result: telemetryCopyRuns.result })
        .from(telemetryCopyRuns)
        .where(eq(telemetryCopyRuns.name, name));
      const at = row?.result.cursor;
      return typeof at === "number" ? at : null;
    },
    save: (at) => recordRun(db, name, Date.now(), { cursor: at }),
  };
}
