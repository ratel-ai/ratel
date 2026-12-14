import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import {
  SITE_QUALITY_EXPERIMENT,
  SITE_QUALITY_THEIRS,
} from "@/lib/console/seed/site-copilot-quality";
import { logsReader, spansReader } from "@/lib/ingest/otlp/clickhouse-write";
import { otelLogs, otelSpans } from "@/lib/ingest/otlp/schema";
import { clickHouseOnly } from "@/lib/platform/clickhouse/only";
import { ch, chRows, fromChDateTime } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { writeClickHouse } from "@/lib/platform/clickhouse/write";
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
 * through Match quality's own pipeline.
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
  refuseWithClickHouseOnly();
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
  // clickhouse-only: the seed refuses to run with the setting on (refuseWithClickHouseOnly).
  const logs = await db
    .delete(otelLogs)
    .where(
      and(eq(otelLogs.projectId, projectId), eq(otelLogs.experimentName, SITE_QUALITY_EXPERIMENT)),
    )
    .returning({ id: otelLogs.id });
  await writeClickHouse(
    db,
    logsReader,
    logs.map((row) => ({ projectId, key: row.id })),
  );
  // clickhouse-only: the seed refuses to run with the setting on (refuseWithClickHouseOnly).
  const spans = await db
    .update(otelSpans)
    .set({ experimentName: null, experimentArm: null, experimentRole: null })
    .where(
      and(
        eq(otelSpans.projectId, projectId),
        eq(otelSpans.experimentName, SITE_QUALITY_EXPERIMENT),
      ),
    )
    .returning({ id: otelSpans.id });
  // The seed's changes, to ClickHouse (ADR-0025).
  await writeClickHouse(
    db,
    spansReader,
    spans.map((row) => ({ projectId, key: row.id })),
  );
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
  db: Db,
): Promise<number> {
  refuseWithClickHouseOnly();
  let tagged = 0;
  const unique = [...new Set(traceIds)];
  for (let offset = 0; offset < unique.length; offset += CHUNK) {
    // clickhouse-only: the seed refuses to run with the setting on (refuseWithClickHouseOnly).
    const rows = await db
      .update(otelSpans)
      .set({
        experimentName: SITE_QUALITY_EXPERIMENT,
        experimentArm: SITE_QUALITY_THEIRS,
        experimentRole: "serving",
      })
      .where(
        and(
          eq(otelSpans.projectId, projectId),
          isNull(otelSpans.parentSpanId),
          inArray(otelSpans.traceId, unique.slice(offset, offset + CHUNK)),
        ),
      )
      .returning({ id: otelSpans.id });
    await writeClickHouse(
      db,
      spansReader,
      rows.map((row) => ({ projectId, key: row.id })),
    );
    tagged += rows.length;
  }
  return tagged;
}

/**
 * The seed reads and changes Postgres spans and logs in place. With `telemetry.clickhouse.only`
 * Postgres holds none, so it stops at once instead of changing nothing: run it on a deployment
 * that writes both stores.
 */
function refuseWithClickHouseOnly(): void {
  if (clickHouseOnly())
    throw new Error(
      "CLICKHOUSE_ONLY: the Site Copilot quality seed changes Postgres spans and logs; run it with CLICKHOUSE_ONLY off",
    );
}
