import { and, desc, eq } from "drizzle-orm";
import {
  SITE_QUALITY_EXPERIMENT,
  SITE_QUALITY_THEIRS,
} from "@/lib/console/seed/site-copilot-quality";
import { spansReader } from "@/lib/ingest/otlp/clickhouse-write";
import { type BuiltRow, withOnlyRetries, writeVersion } from "@/lib/platform/clickhouse/only";
import { type ChSql, ch, chRows, fromChDateTime, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { deleteClickHouseRows, writeClickHouseRows } from "@/lib/platform/clickhouse/write";
import type { getDb } from "@/lib/platform/db/client";
import { swapRuntimeOverride } from "@/lib/synthesis/match-quality/queries";
import {
  matchQualityLabels,
  matchQualityProposals,
  matchQualityRuns,
} from "@/lib/synthesis/match-quality/schema";

/**
 * The database side of the Site Copilot quality seed
 * (`scripts/seed-site-copilot-quality.mts`): taking out what it wrote, reading
 * when each stored turn happened, and tagging the turns its experiment ran in.
 * The searches themselves go in through the OTLP logs handler, and the runs
 * through Match quality's own pipeline. Spans and logs are in ClickHouse, their
 * only store (ADR-0025): a change is a new version of the row.
 */

type Db = ReturnType<typeof getDb>;

/** Queries over trace ids stay well under Postgres's bind-parameter ceiling. */
const CHUNK = 500;

/** The key the Site Copilot seed creates with the project (`seed-site-copilot.mts`). */
export const SITE_COPILOT_KEY_NAME = "site-copilot-seed";

export interface SiteQualityReset {
  overrides: number;
  runs: number;
  labels: number;
  logs: number;
  spans: number;
}

/**
 * Everything the quality seed wrote, taken out: applied rewrites first (each
 * entry gets back the text it had before, newest apply first so an entry
 * rewritten twice ends on its original), then the runs with their frozen
 * searches and rewrites, the answer key, the experiment's records and its tags
 * on the turns. Match quality data on this project is the seed's to replace.
 */
export async function resetSiteQuality(projectId: string, db: Db): Promise<SiteQualityReset> {
  const applied = await db
    .select({
      entryId: matchQualityProposals.entryId,
      previousOverride: matchQualityProposals.previousOverride,
    })
    .from(matchQualityProposals)
    .where(
      and(
        eq(matchQualityProposals.projectId, projectId),
        eq(matchQualityProposals.status, "applied"),
      ),
    )
    .orderBy(desc(matchQualityProposals.appliedAt));
  let overrides = 0;
  for (const row of applied) {
    if (await swapRuntimeOverride(projectId, row.entryId, row.previousOverride, db)) overrides += 1;
  }
  const runs = await db
    .delete(matchQualityRuns)
    .where(eq(matchQualityRuns.projectId, projectId))
    .returning({ id: matchQualityRuns.id });
  const labels = await db
    .delete(matchQualityLabels)
    .where(eq(matchQualityLabels.projectId, projectId))
    .returning({ id: matchQualityLabels.id });
  const logs = await liveRows("logs", projectId, ch`experiment_name = ${SITE_QUALITY_EXPERIMENT}`);
  await withOnlyRetries("logs", projectId, logs.length, async (client) =>
    deleteClickHouseRows(
      client,
      "logs",
      projectId,
      "id",
      logs.map((row) => row._key),
      writeVersion(),
    ),
  );
  const spans = await liveRows(
    "spans",
    projectId,
    ch`experiment_name = ${SITE_QUALITY_EXPERIMENT}`,
  );
  await writeTagged(projectId, spans, {
    experiment_name: null,
    experiment_arm: null,
    experiment_role: null,
  });
  return {
    overrides,
    runs: runs.length,
    labels: labels.length,
    logs: logs.length,
    spans: spans.length,
  };
}

/**
 * When each turn started: its root span's start in ClickHouse, by trace id. Traces not stored are
 * absent. `_db` is unused; `scripts/seed-site-copilot-quality.mts` still passes it.
 */
export async function rootSpanStarts(
  projectId: string,
  traceIds: readonly string[],
  _db?: Db,
): Promise<Map<string, Date>> {
  const client = await telemetryReadClient();
  const starts = new Map<string, Date>();
  const unique = [...new Set(traceIds)];
  for (let offset = 0; offset < unique.length; offset += CHUNK) {
    const rows = await chRows<{ trace_id: string; started_at: string }>(
      client,
      ch`SELECT trace_id, toString(min(started_at)) AS started_at
        FROM spans FINAL
        WHERE project_id = ${projectId} AND parent_span_id IS NULL
          AND trace_id IN ${unique.slice(offset, offset + CHUNK)}
        GROUP BY trace_id`,
    );
    for (const row of rows) starts.set(row.trace_id, fromChDateTime(row.started_at));
  }
  return starts;
}

/**
 * Mark each searched turn as served by the customer's variant, the way the SDK
 * stamps `ratel.experiment.*` on the spans of a request it ran an experiment
 * on. Experiments are found from these tags; their numbers come from the logs.
 */
export async function tagExperimentTraces(
  projectId: string,
  traceIds: readonly string[],
  // Unused: `scripts/seed-site-copilot-quality.mts` still passes it.
  _db?: Db,
): Promise<number> {
  let tagged = 0;
  const unique = [...new Set(traceIds)];
  for (let offset = 0; offset < unique.length; offset += CHUNK) {
    const roots = await liveRows(
      "spans",
      projectId,
      ch`parent_span_id IS NULL AND trace_id IN ${unique.slice(offset, offset + CHUNK)}`,
    );
    await writeTagged(projectId, roots, {
      experiment_name: SITE_QUALITY_EXPERIMENT,
      experiment_arm: SITE_QUALITY_THEIRS,
      experiment_role: "serving",
    });
    tagged += roots.length;
  }
  return tagged;
}

/** The project's live rows of a ClickHouse table that match `where`, each keyed by its id. */
async function liveRows(
  table: "spans" | "logs",
  projectId: string,
  where: ChSql,
): Promise<BuiltRow[]> {
  return withOnlyRetries(table, projectId, 0, (client) =>
    chRows<BuiltRow>(
      client,
      ch`SELECT *, id AS _key FROM ${raw(table)} FINAL
        WHERE project_id = ${projectId} AND ${where} AND is_deleted = 0`,
    ),
  );
}

/** Writes the spans again as a new version with these experiment columns. */
async function writeTagged(
  projectId: string,
  spans: readonly BuiltRow[],
  experiment: Record<string, string | null>,
): Promise<void> {
  const version = writeVersion();
  await writeClickHouseRows(
    null,
    spansReader,
    projectId,
    spans.map((row) => ({ ...row, ...experiment, version, is_deleted: 0 })),
  );
}
