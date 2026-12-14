import { sql } from "drizzle-orm";
import { ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import {
  type BoundReadDb,
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { EVENT_TIME_MS_INT, payloadText, TRACE_EVENTS } from "@/lib/readings/trace-event-reads";
import { errorGroupId, findIncidents } from "@/lib/readings/trace-problems/errors";
import { fingerprintError } from "@/lib/readings/trace-problems/fingerprint";
import {
  DEFAULT_PROBLEM_THRESHOLDS,
  type ProblemThresholds,
} from "@/lib/readings/trace-problems/thresholds";
import { CALL_ERROR_EVENT_TYPES } from "@/lib/readings/trace-problems/timeline";
import type { ErrorFingerprint } from "@/lib/readings/trace-problems/types";

/**
 * The bursts of the last day, for Overview's "Needs attention": errors that
 * hit several sessions at once. A burst needs only the failed calls, so this
 * reads the day's error rows (never the window's every event, as the Session
 * issues page does) and, for what is usual, one count per tool over the
 * baseline. The same rule decides (`findIncidents`), measured against the
 * tool's errors of every cause, so Overview is never quicker to call a burst
 * than the page is. Nothing is stored.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** How far back a burst still shows on Overview. */
export const RECENT_BURST_MS = DAY_MS;
/** What a tool's usual error rate is measured over: the Session issues page's default week. */
export const BURST_BASELINE_DAYS = 7;
/** The most error rows one read takes, newest first. */
export const RECENT_BURST_ROW_LIMIT = 5_000;
/** As much of an error message as is read: a fingerprint uses far less. */
const MAX_ERROR_CHARS = 2_000;

/** One error (a tool and a cause) that came in a burst in the last day. */
export interface RecentBurst {
  /** The error group's id, as the Session issues Errors list names it: `<toolId>|<fingerprint key>`. */
  groupId: string;
  toolId: string;
  error: ErrorFingerprint;
  /** Sessions its bursts of the day hit. */
  sessions: number;
  /** Failed calls in those bursts. */
  errors: number;
  /** How many bursts it came in. */
  bursts: number;
  /** When the newest burst started and ended. */
  startAt: number;
  endAt: number;
}

export interface RecentBurstsRequest {
  projectId: string;
  now?: Date;
  thresholds?: ProblemThresholds;
  /** The most error rows the read takes. */
  rowLimit?: number;
}

const EVENT_TIME = sql`coalesce(occurred_at, received_at)`;
const errorTypes = () =>
  sql.join(
    CALL_ERROR_EVENT_TYPES.map((type) => sql`${type}`),
    sql`, `,
  );

interface ErrorRow extends Record<string, unknown> {
  id: string;
  session_id: string;
  at_ms: string | number;
  tool_id: string;
  took_ms: number | null;
  error: string | null;
}

/**
 * The bursts of the last day, the widest first. Two statements, both on
 * `trace_events_project_type_time_idx`: the day's failed calls, and each
 * tool's failed calls over the baseline.
 */
export async function readRecentBursts(
  db: BoundReadDb,
  request: RecentBurstsRequest,
): Promise<RecentBurst[]> {
  const { projectId } = request;
  const t = request.thresholds ?? DEFAULT_PROBLEM_THRESHOLDS;
  const to = request.now ?? new Date();
  const from = new Date(to.getTime() - RECENT_BURST_MS);
  // Only what a fingerprint and a burst need; the payload stays in the database but for its error text.
  const client = await telemetryReadClient();
  const recent = client
    ? {
        rows: await chRows<ErrorRow>(
          client,
          ch`SELECT id, session_id, ${EVENT_TIME_MS_INT} AS at_ms, tool_id, took_ms,
              leftUTF8(coalesce(error_message, ${payloadText("error")}), ${raw(String(MAX_ERROR_CHARS))})
                AS error
            FROM ${TRACE_EVENTS}
            WHERE project_id = ${projectId} AND type IN ${[...CALL_ERROR_EVENT_TYPES]}
              AND session_id IS NOT NULL AND tool_id IS NOT NULL
              AND event_time >= ${from} AND event_time <= ${to}
            ORDER BY event_time DESC, id DESC
            LIMIT ${raw(String(Math.trunc(request.rowLimit ?? RECENT_BURST_ROW_LIMIT)))}`,
        ),
      }
    : await db.execute<ErrorRow>(sql`
    select id::text as id, session_id,
           (extract(epoch from ${EVENT_TIME}) * 1000)::bigint as at_ms,
           tool_id, took_ms,
           left(coalesce(error_message, payload->>'error'), ${MAX_ERROR_CHARS}) as error
      from trace_events
     where project_id = ${projectId}
       and type in (${errorTypes()})
       and session_id is not null
       and tool_id is not null
       and ${EVENT_TIME} >= ${from.toISOString()}::timestamptz
       and ${EVENT_TIME} <= ${to.toISOString()}::timestamptz
     order by ${EVENT_TIME} desc, id desc
     limit ${request.rowLimit ?? RECENT_BURST_ROW_LIMIT}`);
  if (recent.rows.length < t.burstMinErrors) return [];

  const groups = new Map<
    string,
    {
      toolId: string;
      error: ErrorFingerprint;
      hits: { at: number; sessionId: string; eventId: string; tookMs: number; costUsd: null }[];
    }
  >();
  for (const row of recent.rows) {
    const error = fingerprintError(row.error);
    const groupId = errorGroupId(row.tool_id, error);
    const group = groups.get(groupId) ?? { toolId: row.tool_id, error, hits: [] };
    group.hits.push({
      at: Number(row.at_ms),
      sessionId: row.session_id,
      eventId: row.id,
      tookMs: row.took_ms ?? 0,
      costUsd: null,
    });
    groups.set(groupId, group);
  }
  // A burst takes several errors in several sessions: most groups end here, before the baseline is read.
  const candidates = [...groups].filter(
    ([, group]) =>
      group.hits.length >= t.burstMinErrors &&
      new Set(group.hits.map((hit) => hit.sessionId)).size >= t.burstMinSessions,
  );
  if (candidates.length === 0) return [];

  const baselineFrom = new Date(to.getTime() - BURST_BASELINE_DAYS * DAY_MS);
  const tools = sql.join(
    [...new Set(candidates.map(([, group]) => group.toolId))].map((toolId) => sql`${toolId}`),
    sql`, `,
  );
  const toolIds = [...new Set(candidates.map(([, group]) => group.toolId))];
  const usual = client
    ? {
        rows: await chRows<{ tool_id: string; errors: number }>(
          client,
          ch`SELECT tool_id, count() AS errors FROM ${TRACE_EVENTS}
            WHERE project_id = ${projectId} AND type IN ${[...CALL_ERROR_EVENT_TYPES]}
              AND session_id IS NOT NULL AND tool_id IN ${toolIds}
              AND event_time >= ${baselineFrom} AND event_time <= ${to}
            GROUP BY tool_id`,
        ),
      }
    : await db.execute<{ tool_id: string; errors: string | number }>(sql`
    select tool_id, count(*) as errors
      from trace_events
     where project_id = ${projectId}
       and type in (${errorTypes()})
       and session_id is not null
       and tool_id in (${tools})
       and ${EVENT_TIME} >= ${baselineFrom.toISOString()}::timestamptz
       and ${EVENT_TIME} <= ${to.toISOString()}::timestamptz
     group by tool_id`);
  const baseline = new Map(usual.rows.map((row) => [row.tool_id, Number(row.errors)]));

  const out: RecentBurst[] = [];
  for (const [groupId, group] of candidates) {
    const hits = group.hits.sort((a, b) => a.at - b.at || (a.eventId < b.eventId ? -1 : 1));
    const incidents = findIncidents(
      hits,
      BURST_BASELINE_DAYS * DAY_MS,
      t,
      baseline.get(group.toolId) ?? hits.length,
    );
    if (incidents.length === 0) continue;
    // Hit as few sessions as a one-off: Session issues does not show it, so neither does the Overview.
    const sessions = new Set(incidents.flatMap((incident) => incident.sessionIds)).size;
    if (sessions < t.minIssueSessions) continue;
    // Newest first: the first incident is the latest burst.
    const newest = incidents[0]!;
    out.push({
      groupId,
      toolId: group.toolId,
      error: group.error,
      sessions,
      errors: incidents.reduce((total, incident) => total + incident.errors, 0),
      bursts: incidents.length,
      startAt: newest.startAt,
      endAt: newest.endAt,
    });
  }
  return out.sort(
    (a, b) =>
      b.sessions - a.sessions ||
      b.errors - a.errors ||
      b.startAt - a.startAt ||
      (a.groupId < b.groupId ? -1 : 1),
  );
}

/** The read under the supplementary timeout; throws on failure (Overview falls back to no bursts). */
export function loadRecentBursts(
  request: RecentBurstsRequest,
  db?: BoundReadDb,
): Promise<RecentBurst[]> {
  return withStatementTimeout((tx) => readRecentBursts(tx, request), {
    operation: "overview_error_bursts",
    timeoutMs: supplementaryReadTimeoutMs(),
    ...(db ? { db } : {}),
  });
}
