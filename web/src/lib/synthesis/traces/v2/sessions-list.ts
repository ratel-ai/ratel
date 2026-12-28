import type { ClickHouseClient } from "@clickhouse/client";
import { type SQL, sql } from "drizzle-orm";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { projectParam } from "@/lib/platform/db/project-param";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { getLogger } from "@/lib/platform/logger";
import * as fromClickHouse from "@/lib/synthesis/traces/clickhouse/readers";
import {
  jsonRowsRelation,
  stepEventsOfIds,
  stepEventsOfTraces,
} from "@/lib/synthesis/traces/clickhouse/step-events";
import { traceFilterCondition } from "@/lib/synthesis/traces/clickhouse/trace-filter-sql";
import { listRunAsks } from "@/lib/synthesis/traces/run-details";
import { commitTracesOf, type TraceFilter } from "@/lib/synthesis/traces/trace-filters";
import {
  decodeSessionsCursor,
  encodeSessionsCursor,
  type SessionsCursor,
  type SessionsDb,
} from "@/lib/synthesis/traces-sessions/cursor";
import type { SessionsFilter } from "@/lib/synthesis/traces-sessions/view";
import {
  failedSessionsByLastRunCte,
  lastRunCte,
  sessionFailedByLastRunSql,
  summaryRowsRelation,
} from "./session-status-sql";

/**
 * The Sessions tab (RC-502, decisions
 * sessions-first and session-status): one row per session id, newest last
 * update first, paged by a cursor. A turn with no session id (OTLP ingest
 * keys it by its own trace id) is not a session and is not listed.
 *
 * A session with only an open turn (a live session the idle sweep has not
 * closed yet) is listed too (RC-752): its head is its open turn.
 *
 * The page reads the turn ledger in Postgres (`trace_turns`, and `trace_turn_steps`
 * with their events to find the traces of a runtime-lane or MCP `otlp-run:` turn)
 * and the trace data in ClickHouse (the steps' `trace_events` and the per-trace
 * rollup `traces`), handed to the Postgres query as rows: one walk for the page's heads (closed heads on `trace_turns_closed_ended_idx`,
 * open heads on `trace_turns_open_received_idx`), one aggregate for their
 * numbers. The first and last turn's text is read by trace id for the page's
 * rows only.
 *
 * Status (derived): Active when the session has an open turn or its last
 * activity is less than 5 minutes old; else Failed when its last run failed
 * by the shared failed-run rule (RAT-2130, `session-status-sql.ts`); else
 * Completed. One failed step the agent recovered from does not fail it.
 *
 * PRIVACY: the text is read only through `listRunAsks`; every other read is ids, counts and times.
 */

export type SessionStatus = "active" | "failed" | "completed";

export interface SessionListRow {
  id: string;
  status: SessionStatus;
  /** The first turn's ask; null when text is off or the turn has no trace. */
  firstMessage: string | null;
  /** The last turn's ask; null as above. */
  lastTurn: string | null;
  turns: number;
  startedAt: string;
  lastActivityAt: string;
  durationMs: number;
  tokens: number;
  costUsd: number;
  /** The first and last turn's traces (OTLP turns only), in turn order. */
  traceIds: string[];
  href: string;
}

export interface SessionListPage {
  items: SessionListRow[];
  nextCursor: string | null;
}

export interface ListSessionListOptions {
  filter: SessionsFilter;
  cursor?: string | null;
  limit?: number;
  /** The clock the Active status reads; tests pin it. */
  now?: Date;
  /** RC-505 property filters: a session matches when any of its turns does. */
  traces?: TraceFilter;
  /**
   * RTL-25: the tab's window. A session is in it when its last activity (its latest turn's end,
   * open or closed) is at or after `since` and before `until`, the Sessions summary's rule.
   */
  since?: Date;
  until?: Date;
}

export const SESSION_LIST_PAGE_SIZE = 50;
export const ACTIVE_WINDOW_MS = 5 * 60_000;
const MAX_PAGE_SIZE = 100;
const OTLP_KEY = "otlp:";
const AT_FORMAT = `YYYY-MM-DD"T"HH24:MI:SS.US"Z"`;
const logger = getLogger("traces-sessions-list");

/** One page of sessions. */
export async function listSessionList(
  projectId: string,
  options: ListSessionListOptions,
  db: SessionsDb = getDb(),
): Promise<SessionListPage> {
  const limit = Math.min(
    Math.max(1, Math.trunc(options.limit ?? SESSION_LIST_PAGE_SIZE)),
    MAX_PAGE_SIZE,
  );
  const clickHouse = await telemetryReadClient();
  const heads = rowsOf<{ id: string; at: string }>(
    await db.execute(
      sessionListPageQuery(
        projectId,
        options.filter,
        decodeSessionsCursor(options.cursor),
        limit + 1,
        options.traces,
        await clickHouseSummaries(clickHouse, projectId, options.filter, options.traces, db),
        options.since && options.until ? { since: options.since, until: options.until } : undefined,
      ),
    ),
  );
  const page = heads.slice(0, limit);
  const last = page.at(-1);
  const nextCursor =
    heads.length > limit && last ? encodeSessionsCursor({ at: last.at, id: last.id }) : null;
  const items = await loadRows(
    projectId,
    page.map((head) => head.id),
    options.now ?? new Date(),
    db,
    clickHouse,
  );
  logger.info(
    {
      project_id: projectId,
      filter: options.filter,
      rows: items.length,
      more: nextCursor !== null,
    },
    "traces_session_list_page_loaded",
  );
  return { items, nextCursor };
}

/**
 * The rows of these sessions, as the list shows them, each session whole; in the order of the ids.
 * An id that is no session of the project is left out. At most one page of ids.
 */
export async function listSessionsById(
  projectId: string,
  ids: readonly string[],
  { now = new Date() }: { now?: Date } = {},
  db: SessionsDb = getDb(),
): Promise<SessionListRow[]> {
  if (ids.length > MAX_PAGE_SIZE)
    throw new Error(`one read takes ${MAX_PAGE_SIZE} sessions at most: got ${ids.length}`);
  return loadRows(projectId, [...new Set(ids)], now, db, await telemetryReadClient());
}

/** `listSessionList` under the read statement timeout, on its own connection. */
export function loadSessionListPage(
  projectId: string,
  options: ListSessionListOptions,
  timeoutMs?: number | null,
): Promise<SessionListPage> {
  return withStatementTimeout((db) => listSessionList(projectId, options, db), {
    operation: "traces_session_list_page",
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

/**
 * Session heads past the cursor: each session's latest turn, open or closed, and with a window
 * only those whose end is in it (a session is in a window by its last activity). The heads are
 * always the Postgres ledger, so the window applies the same way when the summaries come from
 * ClickHouse.
 * Closed heads walk backwards on `trace_turns_closed_ended_idx` under the
 * LIMIT; open heads (few: one per live session) join them. Turns keyed by
 * their own trace id (no session id) are skipped. `fromClickHouse` holds the
 * ClickHouse rows the Failed filter and a trace filter join; a part it lacks
 * reads as no rows.
 */
export function sessionListPageQuery(
  projectId: string,
  filter: SessionsFilter,
  cursor: SessionsCursor | null,
  limit: number,
  traces?: TraceFilter,
  fromClickHouse: ClickHouseSummaries = {},
  window?: { since: Date; until: Date },
): SQL {
  const matches = traceFilterCondition(projectId, traces);
  // Failed sessions are found once per page (RAT-2130: the sessions whose last
  // run failed), not one lookup per walked turn.
  const failedSessions = failedSessionsByLastRunCte(
    projectId,
    OTLP_KEY,
    fromClickHouse.summaries ?? summaryRowsRelation(projectId, []),
    fromClickHouse.events ?? noEvents(projectId),
  );
  // The walk ends at the LIMIT: planned as any project, it walks the index and probes each turn.
  const project = projectParam(projectId);
  const lead = filter === "failed" ? sql`,` : sql`with`;
  return sql`
    ${filter === "failed" ? failedSessions : sql``}
    ${
      matches
        ? matchedSessionsOf(
            projectId,
            fromClickHouse.matchedTraceIds ?? [],
            lead,
            fromClickHouse.matchedEvents ?? noEvents(projectId),
          )
        : sql``
    }
    select h.id, to_char(h.ended_at at time zone 'UTC', ${AT_FORMAT}) as at from (
      (${heads("closed")})
      union all
      (${heads("open")})
    ) h
    order by h.ended_at desc, h.id collate "C" desc
    limit ${limit}`;

  function heads(status: "open" | "closed"): SQL {
    return sql`select t.session_id as id, t.ended_at
      from trace_turns t
      where t.project_id = ${project} and t.status = ${status} and t.turn_key <> ${OTLP_KEY} || t.session_id
        ${window ? sql`and t.ended_at >= ${window.since.toISOString()}::timestamptz and t.ended_at < ${window.until.toISOString()}::timestamptz` : sql``}
        ${cursor ? sql`and t.ended_at <= ${cursor.at}::timestamptz and (t.ended_at < ${cursor.at}::timestamptz or t.session_id collate "C" < ${cursor.id})` : sql``}
        and not exists (
          select 1 from trace_turns n
          where n.project_id = t.project_id and n.session_id = t.session_id and (n.ended_at, n.id) > (t.ended_at, t.id)
        )
        ${filter === "failed" ? sql`and t.session_id in (select session_id from failed_sessions)` : sql``}
        ${matches ? sql`and t.session_id in (select session_id from matched_sessions)` : sql``}
      order by t.ended_at desc, t.session_id collate "C" desc
      limit ${limit}`;
  }
}

/**
 * RC-505: the sessions with a turn whose trace matches the trace filter, found once per page like
 * `failed_sessions`. The matching traces' ids come from ClickHouse `traces`
 * (`clickhouse/readers.ts#matchingTraceIds`). A turn's trace is its `otlp:` key (on
 * `trace_turns_project_turn_key_idx`), else a trace its steps' events carry (a runtime-lane turn),
 * as in `loadRows`. `lead` opens the WITH, or continues it after `failed_sessions`.
 */
function matchedSessionsOf(
  projectId: string,
  traceIds: readonly string[],
  lead: SQL,
  events: SQL,
): SQL {
  const ids = textArrayParam(traceIds);
  return sql`${lead} matched_sessions as (
      select m.session_id from trace_turns m
      where m.project_id = ${projectId}
        and m.turn_key = any(${textArrayParam(traceIds.map((id) => `${OTLP_KEY}${id}`))})
      union
      select m.session_id from trace_turns m
      join trace_turn_steps st on st.project_id = m.project_id and st.turn_id = m.id
      join ${events} e on e.project_id = st.project_id and e.id = st.trace_event_id
      where m.project_id = ${projectId} and e.trace_id = any(${ids})
    )`;
}

/**
 * What the Sessions reads take from ClickHouse: the summary rows of the project's session traces
 * (for the Failed filter) and the ids of the traces that match a trace filter.
 */
export interface ClickHouseSummaries {
  summaries?: SQL;
  /** The events of the project's steps, for the Failed filter (`clickhouse/step-events.ts`). */
  events?: SQL;
  matchedTraceIds?: string[];
  /** The events of the matching traces. */
  matchedEvents?: SQL;
}

/**
 * The ClickHouse parts of a page's head walk. The Failed filter reads every session of the
 * project: the trace ids of its turns come from the ledger, their summary rows from ClickHouse.
 */
async function clickHouseSummaries(
  clickHouse: ClickHouseClient,
  projectId: string,
  filter: SessionsFilter,
  traces: TraceFilter | undefined,
  db: SessionsDb,
): Promise<ClickHouseSummaries> {
  const failed = async () => {
    const events = await stepEventsOfIds(
      clickHouse,
      projectId,
      projectStepEventIdsQuery(projectId),
      db,
    );
    const ids = rowsOf<{ trace_id: string }>(
      await db.execute(projectTurnTraceIdsQuery(projectId, events)),
    ).map((row) => row.trace_id);
    const rows = await fromClickHouse.traceSummaryRows(clickHouse, projectId, ids);
    return { summaries: summaryRowsRelation(projectId, rows), events };
  };
  const matched = async () => {
    const commits = await commitTracesOf(projectId, traces, db);
    const ids = await fromClickHouse.matchingTraceIds(clickHouse, projectId, traces ?? {}, commits);
    return {
      matchedTraceIds: ids,
      matchedEvents: await stepEventsOfTraces(clickHouse, projectId, ids),
    };
  };
  const [failedParts, matchedParts] = await Promise.all([
    filter === "failed" ? failed() : undefined,
    traceFilterCondition(projectId, traces) ? matched() : undefined,
  ]);
  return { ...failedParts, ...matchedParts };
}

/**
 * The trace ids of every turn of the project, as `failedSessionsByLastRunCte` finds them: an
 * `otlp:` turn's key, else the traces its steps' events carry.
 */
function projectTurnTraceIdsQuery(projectId: string, events: SQL): SQL {
  const project = projectParam(projectId);
  return sql`select substr(f.turn_key, ${OTLP_KEY.length + 1}) as trace_id from trace_turns f
      where f.project_id = ${project} and f.turn_key like ${`${OTLP_KEY}%`}
    union
    select e.trace_id from trace_turns f
      join trace_turn_steps st on st.project_id = f.project_id and st.turn_id = f.id
      join ${events} e on e.project_id = st.project_id and e.id = st.trace_event_id
      where f.project_id = ${project} and f.turn_key not like ${`${OTLP_KEY}%`}
        and e.trace_id is not null`;
}

/** The event ids of the steps of every turn of the project that is not an `otlp:` turn. */
function projectStepEventIdsQuery(projectId: string): SQL {
  const project = projectParam(projectId);
  return sql`select st.trace_event_id as id from trace_turns f
      join trace_turn_steps st on st.project_id = f.project_id and st.turn_id = f.id
      where f.project_id = ${project} and f.turn_key not like ${`${OTLP_KEY}%`}`;
}

/** No step events: the relation a query-shape read without ClickHouse rows joins. */
function noEvents(projectId: string): SQL {
  return jsonRowsRelation(
    [],
    "v(id uuid, trace_id text)",
    sql`${projectId}::uuid as project_id, v.*`,
  );
}

function textArrayParam(values: readonly string[]): SQL {
  return sql`${sql.param([...values])}::text[]`;
}

/** The status of a session, per decision session-status. */
export function sessionStatus(
  { open, failed, lastActivityAt }: { open: boolean; failed: boolean; lastActivityAt: Date },
  now: Date,
): SessionStatus {
  if (open || now.getTime() - lastActivityAt.getTime() < ACTIVE_WINDOW_MS) return "active";
  return failed ? "failed" : "completed";
}

interface SessionAggregate {
  id: string;
  turns: number;
  started_at: string;
  ended_at: string;
  open: boolean;
  failed: boolean;
  tokens: string | number | null;
  cost: string | number | null;
  first_trace: string | null;
  last_trace: string | null;
}

/**
 * The page's sessions in head order: one aggregate on `(project, session,
 * status)`, then the two asks. Every turn counts, open or closed. A turn's
 * ask is its `otlp:` key's trace, else the first trace its steps' events carry
 * (a runtime-lane or `otlp-run:` turn). Tokens and cost add every trace of the
 * session's turns (an MCP `otlp-run:` turn holds one trace per tool call),
 * each trace once per session, however many turns of both lanes hold it.
 */
async function loadRows(
  projectId: string,
  sessionIds: readonly string[],
  now: Date,
  db: SessionsDb,
  clickHouse: ClickHouseClient,
): Promise<SessionListRow[]> {
  if (sessionIds.length === 0) return [];
  // Reads by the page's keys: planned as any project, each read takes the key's index.
  const project = projectParam(projectId);
  // The events of the page's turns' steps, and the summaries of the page's traces: ids from the
  // ledger, rows from ClickHouse.
  const events = await stepEventsOfIds(
    clickHouse,
    projectId,
    sql`select st.trace_event_id as id from trace_turns t
      join trace_turn_steps st on st.project_id = t.project_id and st.turn_id = t.id
      where t.project_id = ${project} and t.session_id in (${sql.join(
        sessionIds.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    db,
  );
  const summaries = summaryRowsRelation(
    projectId,
    await fromClickHouse.traceSummaryRows(
      clickHouse,
      projectId,
      rowsOf<{ trace_id: string }>(
        await db.execute(
          sql`${sessionTracesCtes(project, sessionIds, events)} select distinct trace_id from session_traces`,
        ),
      ).map((row) => row.trace_id),
    ),
  );
  const aggregates = rowsOf<SessionAggregate>(
    await db.execute(sql`
      ${sessionTracesCtes(project, sessionIds, events)},
      traces as (
        select r.session_id, sum(s.input_tokens + s.output_tokens) as tokens, sum(s.cost_usd) as cost
        from session_traces r
        join ${summaries} s on s.project_id = ${project} and s.trace_id = r.trace_id
        group by r.session_id
      )
      , ${lastRunCte("last_run", project, "session_traces", summaries)}
      select t.session_id as id,
        count(*)::int as turns,
        to_char(min(t.started_at) at time zone 'UTC', ${AT_FORMAT}) as started_at,
        to_char(max(t.ended_at) at time zone 'UTC', ${AT_FORMAT}) as ended_at,
        bool_or(t.status = 'open') as open,
        ${sessionFailedByLastRunSql("t", "l")} as failed,
        max(x.tokens) as tokens,
        max(x.cost) as cost,
        (array_agg(t.trace_id order by t.started_at, t.id))[1] as first_trace,
        (array_agg(t.trace_id order by t.started_at desc, t.id desc))[1] as last_trace
      from turns t
      left join traces x on x.session_id = t.session_id
      left join last_run l on l.session_id = t.session_id
      group by t.session_id`),
  );
  return toRows(projectId, sessionIds, aggregates, now, db);
}

/**
 * `with turns, session_traces`: the page's sessions' turns, each with its ask's trace, and every
 * trace of their turns, as `loadRows` reads them.
 */
function sessionTracesCtes(project: SQL, sessionIds: readonly string[], events: SQL): SQL {
  return sql`
      with turns as (
        select t.session_id, t.id, t.turn_key, t.status, t.started_at, t.ended_at, t.error_count,
          coalesce(
            case when t.turn_key like 'otlp:%' then substr(t.turn_key, ${OTLP_KEY.length + 1}) end,
            (select e.trace_id from trace_turn_steps st
              join ${events} e on e.project_id = st.project_id and e.id = st.trace_event_id
              where st.project_id = t.project_id and st.turn_id = t.id and e.trace_id is not null
              order by st.ordinal limit 1)
          ) as trace_id
        from trace_turns t
        where t.project_id = ${project} and t.session_id in (${sql.join(
          sessionIds.map((id) => sql`${id}`),
          sql`, `,
        )})
      ),
      session_traces as (
        select session_id, trace_id from turns where trace_id is not null
        union
        select t.session_id, e.trace_id from turns t
        join trace_turn_steps st on st.project_id = ${project} and st.turn_id = t.id
        join ${events} e on e.project_id = st.project_id and e.id = st.trace_event_id
        where e.trace_id is not null
          -- The steps of an otlp: turn carry the trace of its key (rule 4 of ledger/turns/segment.ts).
          and t.turn_key not like ${`${OTLP_KEY}%`}
      )`;
}

/** The page's rows in head order, with the first and last turn's asks. */
async function toRows(
  projectId: string,
  sessionIds: readonly string[],
  aggregates: readonly SessionAggregate[],
  now: Date,
  db: SessionsDb,
): Promise<SessionListRow[]> {
  const byId = new Map(aggregates.map((row) => [row.id, row]));
  const asks = await listRunAsks(
    projectId,
    aggregates
      .flatMap((row) => [row.first_trace, row.last_trace])
      .filter((id): id is string => !!id),
    db,
  );
  const askOf = (traceId: string | null) => (traceId ? (asks.get(traceId)?.prompt ?? null) : null);

  const projectPath = `/project/${encodeURIComponent(projectId)}`;
  return sessionIds.flatMap((id): SessionListRow[] => {
    const row = byId.get(id);
    if (!row?.started_at || !row.ended_at) return [];
    const startedAt = new Date(row.started_at);
    const lastActivityAt = new Date(row.ended_at);
    return [
      {
        id,
        status: sessionStatus(
          { open: row.open === true, failed: row.failed === true, lastActivityAt },
          now,
        ),
        firstMessage: askOf(row.first_trace),
        lastTurn: askOf(row.last_trace),
        turns: row.turns,
        startedAt: startedAt.toISOString(),
        lastActivityAt: lastActivityAt.toISOString(),
        durationMs: Math.max(0, lastActivityAt.getTime() - startedAt.getTime()),
        tokens: Number(row.tokens ?? 0),
        costUsd: Number(row.cost ?? 0),
        traceIds: [
          ...new Set([row.first_trace, row.last_trace].filter((trace): trace is string => !!trace)),
        ],
        href: `${projectPath}/sessions/${encodeURIComponent(id)}`,
      },
    ];
  });
}

function rowsOf<Row>(result: unknown): Row[] {
  return ((result as { rows?: Row[] }).rows ?? (result as Row[])) as Row[];
}
