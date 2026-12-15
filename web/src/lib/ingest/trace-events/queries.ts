import { listTopSearchQueriesCh } from "@/lib/ingest/trace-events/clickhouse-read";
import {
  type ConsolidateTraceEventsOptions,
  consolidateTraceEvents,
  type TraceEventIngestDb,
} from "@/lib/ingest/trace-events/consolidate";
import { deterministicEventId, type ParsedTraceEvent } from "@/lib/ingest/trace-events/parse";
import { type NewTraceEventReject, traceEventRejects } from "@/lib/ingest/trace-events/schema";
import { all, ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { storableRow } from "@/lib/platform/storable";

/**
 * The trace event reads and writes (owned fragment of the upstream queries hub, ADR-0004): the
 * ingest path, the top search queries, and the joins the MCP improvement tools read (skills
 * searched but never invoked, the erroring tools, the queries that surfaced a skill). The reads
 * are of ClickHouse, the store of the trace events.
 */

export type TraceDb = Pick<ReturnType<typeof getDb>, "select" | "insert">;
export type TraceEventRejectInput = Omit<NewTraceEventReject, "id" | "projectId" | "receivedAt"> & {
  /**
   * Stable content hash of the raw rejected item. Keys the reject id when the
   * item carries no event_id, so distinct anonymous rejects with the same
   * reason don't collapse to one row while an exact retry still dedupes.
   * Never stored: id derivation only.
   */
  payloadHash?: string | null;
};

const ERROR_TYPES = ["invoke_error", "gateway_error", "upstream_error"] as const;

/** Skills that search surfaced and the agent never invoked, most surfaced first. */
export async function listSkillsSearchedButNeverInvoked(
  projectId: string,
  opts: { endUserId?: string } = {},
  // Unused: the callers still pass their database handle.
  _db?: TraceDb,
): Promise<Array<{ skillId: string; searchAppearances: number }>> {
  const user = opts.endUserId ? ch`AND end_user_id = ${opts.endUserId}` : raw("");
  const rows = await chRows<{ skillId: string; searchAppearances: number }>(
    await telemetryReadClient(),
    ch`SELECT target_id AS skillId, count() AS searchAppearances
      FROM trace_event_hits FINAL
      WHERE project_id = ${projectId} AND target_type = 'skill' ${user}
        AND target_id NOT IN (
          SELECT assumeNotNull(skill_id) FROM trace_events FINAL
          WHERE project_id = ${projectId} AND type = 'skill_invoke' AND skill_id IS NOT NULL ${user})
      GROUP BY target_id
      ORDER BY searchAppearances DESC, skillId ASC`,
  );
  return rows.map((row) => ({
    skillId: row.skillId,
    searchAppearances: Number(row.searchAppearances),
  }));
}

/** The tools with the most errors of any kind (invoke, gateway, upstream) since `since`. */
export async function listTopErroringTools(
  projectId: string,
  opts: { since?: Date; limit?: number; endUserId?: string } = {},
  // Unused: the callers still pass their database handle.
  _db?: TraceDb,
): Promise<Array<{ toolId: string; errors: number }>> {
  const rows = await chRows<{ toolId: string; errors: number }>(
    await telemetryReadClient(),
    ch`SELECT assumeNotNull(tool_id) AS toolId, count() AS errors
      FROM trace_events FINAL
      WHERE ${all(
        ch`project_id = ${projectId} AND type IN ${[...ERROR_TYPES]} AND tool_id IS NOT NULL`,
        opts.since ? ch`event_time >= ${opts.since}` : undefined,
        opts.endUserId ? ch`end_user_id = ${opts.endUserId}` : undefined,
      )}
      GROUP BY tool_id
      ORDER BY errors DESC, toolId ASC
      LIMIT ${raw(String(Math.max(0, Math.floor(opts.limit ?? 20))))}`,
  );
  return rows.map((row) => ({ toolId: row.toolId, errors: Number(row.errors) }));
}

/** The search queries that surfaced one skill, most frequent first. */
export async function listSearchQueriesForSkillHit(
  projectId: string,
  skillId: string,
  limit = 8,
  opts: { endUserId?: string } = {},
  // Unused: the callers still pass their database handle.
  _db?: TraceDb,
): Promise<string[]> {
  const rows = await chRows<{ query: string }>(
    await telemetryReadClient(),
    ch`SELECT e.query AS query, count() AS appearances
      FROM (SELECT trace_event_id FROM trace_event_hits FINAL
          WHERE ${all(
            ch`project_id = ${projectId} AND target_type = 'skill' AND target_id = ${skillId}`,
            opts.endUserId ? ch`end_user_id = ${opts.endUserId}` : undefined,
          )}) AS h
        INNER JOIN (SELECT id, assumeNotNull(query) AS query FROM trace_events FINAL
          WHERE project_id = ${projectId} AND query IS NOT NULL) AS e ON e.id = h.trace_event_id
      GROUP BY e.query
      ORDER BY appearances DESC, query ASC
      LIMIT ${raw(String(Math.max(0, Math.floor(limit))))}`,
  );
  return rows.map((row) => row.query);
}

/** The most frequent search queries since `since` (the last 7 days by default). */
export async function listTopSearchQueries(
  projectId: string,
  opts: { since?: Date; limit?: number; endUserId?: string } = {},
  // Unused: the callers still pass their database handle.
  _db?: Pick<TraceDb, "select">,
): Promise<Array<{ query: string; searches: number }>> {
  const rows = await listTopSearchQueriesCh(await telemetryReadClient(), projectId, opts);
  return rows.map((row) => ({ query: row.query, searches: Number(row.searches) }));
}

export async function insertTraceEvents(
  projectId: string,
  events: ParsedTraceEvent[],
  db: TraceEventIngestDb = getDb(),
  options: ConsolidateTraceEventsOptions = {},
): Promise<{ accepted: number }> {
  return consolidateTraceEvents(projectId, events, db, options);
}

export async function insertTraceEventRejects(
  projectId: string,
  rejects: TraceEventRejectInput[],
  db: TraceDb = getDb(),
): Promise<void> {
  if (rejects.length === 0) return;
  await db
    .insert(traceEventRejects)
    .values(
      rejects.map(({ payloadHash, ...reject }) =>
        // The client's own text: a NUL or half of a surrogate pair makes Postgres refuse the batch.
        storableRow({
          ...reject,
          id: deterministicEventId(
            projectId,
            JSON.stringify([reject.eventId ?? payloadHash ?? null, reject.reason]),
          ),
          projectId,
        }),
      ),
    )
    .onConflictDoNothing();
}
