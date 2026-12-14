import { and, eq, sql } from "drizzle-orm";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import { traceSessionIssues } from "@/lib/readings/session-issues/schema";
import { type TraceSignalRow, traceSignals } from "@/lib/readings/trace-signals/schema";
import {
  loadSessionIssue,
  type SessionIssueMarks,
  type SessionIssueRequest,
} from "@/lib/views/health/session-issues/session-marks";
import { contentOptIn } from "@/lib/views/session-replay/runs";
import { AGENT_FOUND_KIND, foundIssueSessions } from "./find";
import { JUDGE_MAX_SESSIONS, type JudgeSession } from "./judge";
import { sessionsOf } from "./sessions";

/**
 * The sessions and trace events an issue names, as an investigation reads and cites them. An
 * Agent health issue names them in its evidence, in one of these shapes (`SignalEvidenceRef`):
 * - turns with the offending step of each (`turnIds` with `traceEventIds`): most detectors;
 * - turns with no single step (`turnIds`, `traceEventIds` null): a chain of steps, as
 *   `sequence_chain` and the `workflow_*` kinds name it; every step of the turn is the issue's;
 * - steps with no turn (`traceEventIds` alone);
 * - neither (`unused_entry`, `health_drop`): no session.
 * A session issue's are read again from its example sessions; an issue the agent found, from the
 * runs its question was true of.
 */

type Db = ReturnType<typeof getDb>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_CHUNK = 500;

/** The trace events an Agent health issue names as its evidence (its offending steps). */
export function signalEventIds(row: Pick<TraceSignalRow, "evidence">): string[] {
  const ids = row.evidence.traceEventIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

/** The turns an Agent health issue names as its evidence. */
export function signalTurnIds(row: Pick<TraceSignalRow, "evidence">): string[] {
  const ids = row.evidence.turnIds;
  return Array.isArray(ids)
    ? ids.filter((id): id is string => typeof id === "string" && UUID.test(id))
    : [];
}

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += ID_CHUNK) out.push(items.slice(i, i + ID_CHUNK));
  return out;
}

const idList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );

/**
 * Every trace event of these sessions, in time order. From ClickHouse when the trace reads use it
 * (RTL-2267).
 */
export async function eventsOfSessions(
  projectId: string,
  sessions: readonly string[],
  db: Db,
): Promise<{ id: string; session_id: string }[]> {
  if (!sessions.length) return [];
  const client = await telemetryReadClient();
  if (client)
    return chRows<{ id: string; session_id: string }>(
      client,
      ch`SELECT id, session_id FROM trace_events FINAL
        WHERE project_id = ${projectId} AND session_id IN ${[...sessions]}
        ORDER BY event_time, id`,
    );
  const events = await db.execute<{ id: string; session_id: string }>(sql`
      select id::text as id, session_id from trace_events
       where project_id = ${projectId}
         and session_id in (${idList(sessions)})
       order by coalesce(occurred_at, received_at), id`);
  return events.rows;
}

/** The sessions of these trace events, by event id. */
export async function sessionsOfEvents(
  projectId: string,
  eventIds: readonly string[],
  db: Db,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const client = eventIds.length ? await telemetryReadClient() : null;
  for (const ids of chunks(eventIds)) {
    const rows = client
      ? await chRows<{ id: string; session_id: string }>(
          client,
          ch`SELECT id, session_id FROM trace_events FINAL
            WHERE project_id = ${projectId} AND session_id IS NOT NULL AND id IN ${[...ids]}`,
        )
      : (
          await db.execute<{ id: string; session_id: string }>(sql`
      select id::text as id, session_id from trace_events
       where project_id = ${projectId}
         and session_id is not null
         and id::text in (${idList(ids)})`)
        ).rows;
    for (const row of rows) out.set(row.id, row.session_id);
  }
  return out;
}

/** Each turn's session and its steps' trace events, in step order. */
async function turnsOf(
  projectId: string,
  turnIds: readonly string[],
  db: Db,
): Promise<Map<string, { sessionId: string; eventIds: string[] }>> {
  const out = new Map<string, { sessionId: string; eventIds: string[] }>();
  for (const ids of chunks(turnIds)) {
    const turns = await db.execute<{ id: string; session_id: string }>(sql`
      select id::text as id, session_id from trace_turns
       where project_id = ${projectId} and id::text in (${idList(ids)})`);
    for (const row of turns.rows) out.set(row.id, { sessionId: row.session_id, eventIds: [] });
    const steps = await db.execute<{
      turn_id: string;
      event_id: string;
      end_id: string | null;
    }>(sql`
      select turn_id::text as turn_id, trace_event_id::text as event_id,
             end_trace_event_id::text as end_id
        from trace_turn_steps
       where project_id = ${projectId} and turn_id::text in (${idList(ids)})
       order by turn_id, ordinal`);
    for (const row of steps.rows) {
      const turn = out.get(row.turn_id);
      if (!turn) continue;
      turn.eventIds.push(row.event_id, ...(row.end_id ? [row.end_id] : []));
    }
  }
  return out;
}

/** One session an issue names, with the trace events of the issue in it. */
export interface IssueSessionEvents {
  sessionId: string;
  eventIds: string[];
}

/**
 * The sessions and events an Agent health issue names, in the order of its evidence: a turn's
 * session and every step of it, and a named step's session. A turn or step no longer stored
 * (pruned after 30 days) names nothing.
 */
export async function signalSessionEvents(
  projectId: string,
  row: Pick<TraceSignalRow, "evidence">,
  db: Db,
): Promise<IssueSessionEvents[]> {
  const rawTurns = Array.isArray(row.evidence.turnIds) ? row.evidence.turnIds : [];
  const rawEvents = Array.isArray(row.evidence.traceEventIds) ? row.evidence.traceEventIds : [];
  const [turns, eventSessions] = await Promise.all([
    turnsOf(projectId, signalTurnIds(row), db),
    sessionsOfEvents(projectId, signalEventIds(row), db),
  ]);
  const bySession = new Map<string, Set<string>>();
  for (let i = 0; i < Math.max(rawTurns.length, rawEvents.length); i += 1) {
    const turn = typeof rawTurns[i] === "string" ? turns.get(rawTurns[i] as string) : undefined;
    const eventId = typeof rawEvents[i] === "string" ? (rawEvents[i] as string) : null;
    const sessionId = turn?.sessionId ?? (eventId ? eventSessions.get(eventId) : undefined);
    if (!sessionId) continue;
    const events = bySession.get(sessionId) ?? new Set<string>();
    if (eventId) events.add(eventId);
    for (const id of turn?.eventIds ?? []) events.add(id);
    bySession.set(sessionId, events);
  }
  return [...bySession].map(([sessionId, events]) => ({ sessionId, eventIds: [...events] }));
}

/** The issue an investigation reads: its finding key, and its signal for an Agent health issue. */
export interface IssueRef {
  projectId: string;
  issueKind: string;
  subjectKey: string;
  signalId: string | null;
}

export interface IssueSessionsDeps {
  db: Db;
  now: Date;
  allowContent?: (projectId: string) => Promise<boolean>;
  readSession?: (request: SessionIssueRequest) => Promise<SessionIssueMarks>;
}

/**
 * The sessions an answer about an issue may cite, at most {@link JUDGE_MAX_SESSIONS}, each with
 * the issue's events in it: an Agent health issue's from its evidence, an issue the agent found
 * from the runs its question was true of, a session issue's read again.
 */
export async function issueSessions(
  issue: IssueRef,
  deps: IssueSessionsDeps,
): Promise<JudgeSession[]> {
  const { db } = deps;
  const { projectId } = issue;
  if (issue.signalId) {
    const [signal] = await db
      .select({ evidence: traceSignals.evidence })
      .from(traceSignals)
      .where(and(eq(traceSignals.projectId, projectId), eq(traceSignals.id, issue.signalId)))
      .limit(1);
    if (!signal) return [];
    return (await signalSessionEvents(projectId, signal, db))
      .slice(0, JUDGE_MAX_SESSIONS)
      .map(({ sessionId, eventIds }) => ({ sessionId, steps: [], issueEventIds: eventIds }));
  }
  if (issue.issueKind === AGENT_FOUND_KIND) {
    // An issue the agent found: any step of the runs its question was true of may be cited.
    const sessions = (await foundIssueSessions(projectId, issue.subjectKey, db)) ?? [];
    const named = sessions.slice(0, JUDGE_MAX_SESSIONS);
    if (!named.length) return [];
    const events = await eventsOfSessions(projectId, named, db);
    return named.map((sessionId) => ({
      sessionId,
      steps: [],
      issueEventIds: events.filter((row) => row.session_id === sessionId).map((row) => row.id),
    }));
  }
  const [row] = await db
    .select()
    .from(traceSessionIssues)
    .where(
      and(
        eq(traceSessionIssues.projectId, projectId),
        eq(traceSessionIssues.kind, issue.issueKind),
        eq(traceSessionIssues.subjectKey, issue.subjectKey),
      ),
    )
    .limit(1);
  if (!row) return [];
  const allowContent = await (deps.allowContent ?? ((id) => contentOptIn(id, db)))(projectId);
  return sessionsOf(
    projectId,
    { row },
    deps.now,
    allowContent,
    deps.readSession ?? ((request) => loadSessionIssue(request, db)),
  );
}

/** The span id of each of the issue's events that has one, by session: span id to event id. */
export async function spanAliases(
  projectId: string,
  sessions: readonly JudgeSession[],
  db: Db,
): Promise<Map<string, Map<string, string>>> {
  const sessionOf = new Map<string, string>();
  for (const session of sessions)
    for (const eventId of session.issueEventIds) sessionOf.set(eventId, session.sessionId);
  const out = new Map<string, Map<string, string>>();
  const client = sessionOf.size ? await telemetryReadClient() : null;
  for (const ids of chunks([...sessionOf.keys()])) {
    const rows = client
      ? await chRows<{ id: string; span_id: string }>(
          client,
          ch`SELECT id, span_id FROM trace_events FINAL
            WHERE project_id = ${projectId} AND span_id IS NOT NULL AND id IN ${[...ids]}
            ORDER BY event_time, id`,
        )
      : (
          await db.execute<{ id: string; span_id: string }>(sql`
      select id::text as id, span_id from trace_events
       where project_id = ${projectId}
         and span_id is not null
         and id::text in (${idList(ids)})
       order by coalesce(occurred_at, received_at), id`)
        ).rows;
    for (const row of rows) {
      const sessionId = sessionOf.get(row.id);
      if (!sessionId) continue;
      const spans = out.get(sessionId) ?? new Map<string, string>();
      const span = row.span_id.toLowerCase();
      if (!spans.has(span)) spans.set(span, row.id);
      out.set(sessionId, spans);
    }
  }
  return out;
}

/**
 * The citations with each span id the agent's read tools show replaced by its event, when that
 * span is one of the issue's events in the cited session. Anything else is left as cited, so the
 * check drops what is outside the issue.
 */
export function citeByEvent<T extends { sessionId: string; eventId: string }>(
  evidence: readonly T[],
  sessions: readonly JudgeSession[],
  aliases: ReadonlyMap<string, ReadonlyMap<string, string>>,
): T[] {
  const events = new Map(sessions.map((s) => [s.sessionId, new Set(s.issueEventIds)]));
  return evidence.map((item) => {
    if (events.get(item.sessionId)?.has(item.eventId)) return item;
    const eventId = aliases.get(item.sessionId)?.get(item.eventId.trim().toLowerCase());
    return eventId ? { ...item, eventId } : item;
  });
}
