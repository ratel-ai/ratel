import { sql } from "drizzle-orm";
import { ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import type { ProblemWindow } from "@/lib/readings/session-issues/queries";
import type { RunSummary } from "@/lib/readings/trace-problems/types";

/**
 * The window's runs for the "Ended without an answer" rule
 * (`readings/trace-problems/detect-run.ts`): each OTel trace with when it
 * started, how long it took and whether it ended on an error
 * (the `traces` table). Whether a run ended without an answer is not read
 * here: the rule reads it from the run's model calls. Each run also carries the
 * task it is one of (`trace_turns.workflow_id` of the run's own turn), for the
 * rule that compares a task's runs on two models
 * (`readings/trace-problems/model-route.ts`). The runs and their releases come from ClickHouse,
 * the tasks from Postgres (RTL-2248).
 */

/** The turn key of a run's own turn: this prefix, then the trace id. */
const OTLP_KEY = "otlp:";

/** The most runs one read takes. */
export const RUN_SUMMARY_LIMIT = 200_000;

/** Newest first and capped. */
export async function readRunSummaries(
  db: BoundReadDb,
  projectId: string,
  window: ProblemWindow,
  limit: number = RUN_SUMMARY_LIMIT,
): Promise<RunSummary[]> {
  // The release is the root span's (null when it has none): a tuple, so that a null is not skipped.
  const rows = await chRows<{
    traceId: string;
    atMs: number;
    durationMs: number;
    hasError: boolean;
    release: string | null;
  }>(
    await telemetryReadClient(),
    ch`SELECT t.trace_id AS traceId,
        intDiv(toUnixTimestamp64Micro(t.started_at) + 500, 1000) AS atMs,
        t.duration_ms AS durationMs, t.has_error AS hasError,
        tupleElement(r.release, 1) AS release
      FROM (
        SELECT trace_id, started_at, duration_ms, has_error FROM traces FINAL
        WHERE project_id = ${projectId} AND started_at >= ${window.from} AND started_at <= ${window.to}
        ORDER BY started_at DESC
        LIMIT ${raw(String(Math.trunc(limit)))}
      ) AS t
      LEFT JOIN (
        SELECT trace_id,
          argMin(tuple(if(mapContains(attributes, 'service.version'), attributes['service.version'], NULL)),
            (isNotNull(parent_span_id), started_at)) AS release
        FROM spans FINAL
        WHERE project_id = ${projectId} AND trace_id IN (
          SELECT trace_id FROM traces FINAL
          WHERE project_id = ${projectId} AND started_at >= ${window.from} AND started_at <= ${window.to}
          ORDER BY started_at DESC
          LIMIT ${raw(String(Math.trunc(limit)))})
        GROUP BY trace_id
      ) AS r ON r.trace_id = t.trace_id
      ORDER BY t.started_at DESC`,
  );
  const tasks = new Map<string, string>();
  for (let i = 0; i < rows.length; i += 5_000) {
    const keys = rows.slice(i, i + 5_000).map((row) => `${OTLP_KEY}${row.traceId}`);
    const result = await db.execute<{ turn_key: string; workflow_id: string }>(sql`
      select distinct on (tt.turn_key) tt.turn_key, tt.workflow_id from trace_turns tt
      where tt.project_id = ${projectId} and tt.workflow_id is not null
        and tt.turn_key in (select jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb))`);
    for (const row of result.rows) tasks.set(row.turn_key.slice(OTLP_KEY.length), row.workflow_id);
  }
  return rows.map((row) => ({
    traceId: row.traceId,
    at: Number(row.atMs),
    durationMs: Number(row.durationMs),
    failed: row.hasError === true,
    release: row.release ?? null,
    task: tasks.get(row.traceId) ?? null,
  }));
}
