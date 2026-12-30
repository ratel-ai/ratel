#!/usr/bin/env tsx
/**
 * Give a cost to stored model calls that have none, or restate the stored
 * costs at the prices of the table now (RC-482). Each call gets the price of its
 * own day: an earlier price in `MODEL_PRICES` applies up to its last day.
 *
 * Ingest prices each call once, with the prices of that moment. A call of a
 * model priced later (a new entry in `MODEL_PRICES`, or a project's own price)
 * keeps a null `cost_usd` on `otel_spans`, `events` and `event_metrics` until
 * this runs. By default it prices every such row whose model has a price now,
 * with the project's own prices first, exactly as ingest would. Calls of a
 * model with no price stay null.
 *
 * `--reprice` restates the rows that already have a cost instead, after a
 * price correction: each gets the cost that ingest would store now, and a row whose model has no
 * price now loses its cost. With `--keep-unpriced` that row keeps the cost it has.
 * `--exclude-organization` (repeatable) leaves an organization's projects alone. An id that names
 * no organization fails the run before it reads or writes a row.
 *
 * `--dry-run` works in both modes: it writes nothing and prints, for each
 * organization, model and table, the rows that would change and their old and
 * new cost totals. A run prints the same table for what it changed. The table names an
 * organization by its id only.
 *
 * Both modes write a page of rows at a time and only the rows whose cost
 * changes, or whose `event_metrics` cost differs from the event's. So a
 * re-run writes nothing, and a run that stopped goes on with the rest when it is started again.
 * Each page writes `events` and `event_metrics` in one transaction.
 *
 * The trace summaries, the agents activity and each figure read from them follow the new costs. A
 * summary keeps its `updated_at`: a run fires no alert for an old trace and scores no trace again.
 * What another reading stored does not follow at once, or at all:
 * - The cost of a task (`trace_task_outcomes`) and of the linked runs and workflows
 *   (`trace_signal_runs`, `trace_signals`): the next signal run reads the sessions of its window again.
 *   Older ones keep the cost of their day.
 * - The stored result of a "Cost per run" scorer, an eval trial and its limits, the baseline of a
 *   fix, and a past incident: they keep the cost they were made with.
 *
 * Usage:
 *   DATABASE_URL=… pnpm --filter @ratel/platform backfill:costs [--dry-run] [--project <project id>]
 *   DATABASE_URL=… pnpm --filter @ratel/platform backfill:costs --reprice [--dry-run]
 *     [--keep-unpriced] [--project <project id>] [--exclude-organization <organization id>]…
 */
import "./load-env";
import { parseArgs } from "node:util";

import { checkClickHouseMigrations } from "@/lib/platform/clickhouse/readiness";
import { getDb } from "@/lib/platform/db/client";
import { type CostChange, repriceCalls } from "@/lib/synthesis/model-pricing/reprice";

async function main() {
  const { values } = parseArgs({
    options: {
      project: { type: "string" },
      reprice: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      "keep-unpriced": { type: "boolean", default: false },
      "exclude-organization": { type: "string", multiple: true, default: [] },
    },
  });
  const projectId = values.project;
  const scope = projectId ? ` in project ${projectId}` : "";
  const log = { info: (line: string) => console.log(line) };

  const { reprice, "dry-run": dryRun, "keep-unpriced": keepUnpriced } = values;
  const excludeOrganizationIds = values["exclude-organization"];
  if (!reprice && (keepUnpriced || excludeOrganizationIds.length > 0)) {
    throw new Error("--keep-unpriced and --exclude-organization need --reprice");
  }

  // As the app at its start: the reads and writes of the spans refuse a ClickHouse not checked.
  await checkClickHouseMigrations();

  const { spans, events, changes } = await repriceCalls(getDb(), {
    calls: reprice ? "priced" : "unpriced",
    projectId,
    excludeOrganizationIds,
    dryRun,
    keepUnpriced,
    log,
  });
  printChanges(changes);
  const name = `${reprice ? "Re-price" : "Cost backfill"}${dryRun ? " dry run" : ""}`;
  const verb = `${dryRun ? "would be " : ""}${reprice ? "changed" : "priced"}`;
  console.log(`✓ ${name} complete: ${spans} spans and ${events} events ${verb}${scope}.`);
  process.exit(0);
}

function printChanges(changes: readonly CostChange[]) {
  if (changes.length === 0) {
    console.log("No stored cost changes.");
    return;
  }
  console.table(
    changes.map((change) => ({
      organization_id: change.organizationId,
      model: change.model,
      table: change.table,
      rows: change.rows,
      unpriced_now: change.unpricedNow,
      old_usd: change.oldUsd.toFixed(6),
      new_usd: change.newUsd.toFixed(6),
      delta_usd: (change.newUsd - change.oldUsd).toFixed(6),
    })),
  );
}

main().catch((err) => {
  console.error(`✗ Cost backfill failed: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
