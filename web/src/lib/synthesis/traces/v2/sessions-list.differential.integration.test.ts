import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { listRunAsks } from "@/lib/synthesis/traces/run-details";
import { type TraceFilter, traceFilterCondition } from "@/lib/synthesis/traces/trace-filters";
import {
  decodeSessionsCursor,
  encodeSessionsCursor,
  type SessionsCursor,
  type SessionsDb,
} from "@/lib/synthesis/traces-sessions/cursor";
import type { SessionsFilter } from "@/lib/synthesis/traces-sessions/view";
import { listSessionList, type SessionListPage, sessionStatus } from "./sessions-list";

/**
 * The differential test of the Sessions list (RTL-15): `listSessionList` against `listBefore`, the
 * queries as they were before the list read a project as a parameter and skipped the steps of an
 * `otlp:` turn. Random sessions from a fixed seed, with every shape a session can have: OTLP turns
 * of one trace, runtime-lane turns that reach their traces through their steps, MCP `otlp-run:`
 * turns of many traces, turns without a session id, open turns, traces without a summary, summary
 * rows of an old version, and tied end times. Every page, with each filter, must be the same.
 */

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const T0 = Date.parse("2026-11-02T09:00:00.000Z");
const NOW = new Date(T0 + 200 * 60_000);
const OTLP_KEY = "otlp:";
const AT_FORMAT = `YYYY-MM-DD"T"HH24:MI:SS.US"Z"`;
const FILTERS: { filter: SessionsFilter; traces?: TraceFilter }[] = [
  { filter: "all" },
  { filter: "failed" },
  { filter: "all", traces: { status: "failed" } },
  { filter: "failed", traces: { minCostUsd: 0.02 } },
];

type TestDb = SessionsDb & Parameters<typeof listRunAsks>[2];
let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: TestDb;

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema }) as unknown as TestDb;
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent'),
      ('${OTHER_PROJECT_ID}', '${ORGANIZATION_ID}', 'Other', 'other');
  `);
  await client.exec(randomSessions(PROJECT_ID, 90, 17));
  await client.exec(randomSessions(OTHER_PROJECT_ID, 30, 5));
});

after(async () => {
  await client.close();
});

for (const options of FILTERS) {
  test(`every page is the same as before: ${JSON.stringify(options)}`, async () => {
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = { ...options, cursor, limit: 7, now: NOW };
      const actual = await listSessionList(PROJECT_ID, page, db);
      const expected = await listBefore(PROJECT_ID, page, db);
      assert.deepEqual(actual, expected, `page ${pages + 1}`);
      cursor = actual.nextCursor;
      pages += 1;
    } while (cursor);
    assert.ok(pages >= (options.filter === "all" && !options.traces ? 5 : 2), `${pages} pages`);
  });
}

/**
 * `count` sessions of 1 to 4 turns, from the seed `seed`. A turn is an OTLP turn of one trace
 * (most), a runtime-lane turn whose steps carry 0 to 2 traces, an MCP `otlp-run:` turn of 2 or
 * 3 traces, or a turn without a session id. A trace has a summary most of the time, failed or not,
 * sometimes with only the `root_error` of an old row, and a model call with an ask.
 */
function randomSessions(project: string, count: number, seed: number): string {
  const random = mulberry32(seed);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)];
  const turns: string[] = [];
  const steps: string[] = [];
  const events: string[] = [];
  const summaries: string[] = [];
  const spans: string[] = [];
  let traceSeq = 0;
  let eventSeq = 0;
  const id = (kind: string, n: number) =>
    `${kind}${n.toString(16).padStart(12, "0")}`.padStart(32, "0");
  const uuid = (hex: string) =>
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  const iso = (offset: number) => new Date(T0 + offset).toISOString();
  const newTrace = (start: number): string => {
    traceSeq += 1;
    const trace = id(project === PROJECT_ID ? "a" : "b", traceSeq);
    if (random() < 0.85) {
      const failed = random() < 0.3;
      // A row of an old version has no `run_failed`: its root's status decides.
      const old = random() < 0.3;
      summaries.push(
        `('${project}', '${trace}', '${iso(start)}', 1000, ${failed}, ${old ? "null" : failed}, ${old ? failed : failed && random() < 0.5}, ${Math.floor(random() * 50)}, ${Math.floor(random() * 50)}, ${(random() * 0.05).toFixed(6)}, '${iso(start)}')`,
      );
    }
    if (random() < 0.7) {
      const ask = JSON.stringify([
        { role: "user", parts: [{ type: "text", content: `ask ${trace.slice(-4)}` }] },
      ]).replaceAll("'", "''");
      spans.push(
        `('${uuid(id(project === PROJECT_ID ? "c" : "7", traceSeq * 2))}', '${project}', '${trace}', '${trace.slice(0, 16)}', null, 'invoke_agent a', 1, 'other', '${iso(start)}', '${iso(start + 900)}', 900, 1, '{}')`,
        `('${uuid(id(project === PROJECT_ID ? "c" : "7", traceSeq * 2 + 1))}', '${project}', '${trace}', '${trace.slice(16)}', '${trace.slice(0, 16)}', 'chat', 3, 'llm_call', '${iso(start + 1)}', '${iso(start + 800)}', 799, 1, '${JSON.stringify({ "gen_ai.input.messages": ask })}')`,
      );
    }
    return trace;
  };
  const newStep = (turn: string, ordinal: number, trace: string | null, at: number) => {
    eventSeq += 1;
    const event = uuid(id(project === PROJECT_ID ? "e" : "f", eventSeq));
    events.push(
      `('${event}', '${project}', 'invoke_end', 'c${project.slice(0, 4)}${eventSeq}', ${trace ? `'${trace}'` : "null"}, '${iso(at)}', '{}')`,
    );
    steps.push(
      `('${turn}', '${project}', ${ordinal}, 'invoke', 'invoke_end', '${event}', '${iso(at)}', '${iso(at)}')`,
    );
  };
  let turnSeq = 0;
  for (let s = 0; s < count; s += 1) {
    const session = `session-${s % 3 === 0 ? "z" : "a"}${s}`;
    // A few sessions end at the same minute, so the cursor's tie on the id matters.
    let at = Math.floor(random() * 180) * 60_000;
    const turnCount = 1 + Math.floor(random() * 4);
    for (let n = 0; n < turnCount; n += 1) {
      turnSeq += 1;
      const turn = uuid(id(project === PROJECT_ID ? "d" : "9", turnSeq));
      const start = at;
      const end = start + pick([0, 500, 4_000]);
      at = end + pick([0, 60_000, 300_000]);
      const status = n === turnCount - 1 && random() < 0.1 ? "open" : "closed";
      const errors = random() < 0.25 ? 1 : 0;
      const kind = pick(["otlp", "otlp", "otlp", "otlp", "runtime", "run", "sessionless"]);
      const row = (sessionId: string, key: string, lane: string) =>
        `('${turn}', '${project}', '${sessionId}', '${key}', '${lane}', '${lane}', '${status}', '${iso(start)}', '${iso(end)}', '${iso(end)}', ${errors})`;
      if (kind === "otlp" || kind === "sessionless") {
        const trace = newTrace(start);
        turns.push(row(kind === "otlp" ? session : trace, `${OTLP_KEY}${trace}`, "otlp"));
        // Rule 4 of ledger/turns/segment.ts: the steps of an otlp: turn carry its trace.
        for (let o = 0; o < Math.floor(random() * 3); o += 1) newStep(turn, o, trace, start + o);
      } else if (kind === "runtime") {
        turns.push(row(session, `declared:${turn}`, "runtime"));
        for (let o = 0; o < Math.floor(random() * 3); o += 1)
          newStep(turn, o, random() < 0.8 ? newTrace(start + o) : null, start + o);
      } else {
        turns.push(row(session, `otlp-run:${turn}`, "otlp"));
        for (let o = 0; o < 2 + Math.floor(random() * 2); o += 1)
          newStep(turn, o, newTrace(start + o * 100), start + o * 100);
      }
    }
  }
  return `
    insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status, started_at, ended_at, last_received_at, error_count) values
      ${turns.join(",\n      ")};
    insert into trace_events (id, project_id, type, client_event_id, trace_id, occurred_at, payload) values
      ${events.join(",\n      ")};
    insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id, occurred_at, received_at) values
      ${steps.join(",\n      ")};
    insert into otel_trace_summaries (project_id, trace_id, started_at, duration_ms, has_error, run_failed, root_error, input_tokens, output_tokens, cost_usd, spans_max_received_at) values
      ${summaries.join(",\n      ")};
    insert into otel_spans (id, project_id, trace_id, span_id, parent_span_id, name, kind, span_class, started_at, ended_at, duration_ms, status_code, attributes) values
      ${spans.join(",\n      ")};
  `;
}

function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---- The Sessions list before RTL-15: `sessions-list.ts` and `session-status-sql.ts` at db44a48f. ---- */

interface ListBeforeOptions {
  filter: SessionsFilter;
  cursor?: string | null;
  limit: number;
  now: Date;
  traces?: TraceFilter;
}

async function listBefore(
  projectId: string,
  options: ListBeforeOptions,
  on: TestDb,
): Promise<SessionListPage> {
  const heads = rowsOf<{ id: string; at: string }>(
    await on.execute(
      pageQueryBefore(
        projectId,
        options.filter,
        decodeSessionsCursor(options.cursor),
        options.limit + 1,
        options.traces,
      ),
    ),
  );
  const page = heads.slice(0, options.limit);
  const last = page.at(-1);
  const nextCursor =
    heads.length > options.limit && last
      ? encodeSessionsCursor({ at: last.at, id: last.id })
      : null;
  const items = await rowsBefore(
    projectId,
    page.map((head) => head.id),
    options.now,
    on,
  );
  return { items, nextCursor };
}

function pageQueryBefore(
  projectId: string,
  filter: SessionsFilter,
  cursor: SessionsCursor | null,
  limit: number,
  traces?: TraceFilter,
): SQL {
  const matches = traceFilterCondition(projectId, traces);
  const failedSessions = sql`with session_traces_all as (
      select f.session_id, substr(f.turn_key, ${OTLP_KEY.length + 1}) as trace_id from trace_turns f
      where f.project_id = ${projectId} and f.turn_key like ${`${OTLP_KEY}%`}
      union
      select f.session_id, e.trace_id from trace_turns f
      join trace_turn_steps st on st.project_id = f.project_id and st.turn_id = f.id
      join trace_events e on e.project_id = st.project_id and e.id = st.trace_event_id
      where f.project_id = ${projectId} and e.trace_id is not null
    ),
    ${lastRunBefore("last_runs_all", projectId, "session_traces_all")},
    failed_sessions as (
      select l.session_id from last_runs_all l where l.failed
      union
      select h.session_id from (
        select distinct on (t.session_id) t.session_id, t.error_count from trace_turns t
        where t.project_id = ${projectId}
        order by t.session_id, t.ended_at desc, t.id desc
      ) h
      where h.error_count > 0
        and not exists (select 1 from last_runs_all l where l.session_id = h.session_id)
    )`;
  const matchedSessions = (condition: SQL, lead: SQL) => sql`${lead} matched_sessions as (
      select m.session_id from otel_trace_summaries s
      join trace_turns m on m.project_id = s.project_id and m.turn_key = ${OTLP_KEY} || s.trace_id
      where s.project_id = ${projectId} and ${condition}
      union
      select m.session_id from trace_turns m
      join trace_turn_steps st on st.project_id = m.project_id and st.turn_id = m.id
      join trace_events e on e.project_id = st.project_id and e.id = st.trace_event_id
      join otel_trace_summaries s on s.project_id = e.project_id and s.trace_id = e.trace_id
      where m.project_id = ${projectId} and ${condition}
    )`;
  const heads = (status: "open" | "closed") => sql`select t.session_id as id, t.ended_at
      from trace_turns t
      where t.project_id = ${projectId} and t.status = ${status} and t.turn_key <> ${OTLP_KEY} || t.session_id
        ${cursor ? sql`and t.ended_at <= ${cursor.at}::timestamptz and (t.ended_at < ${cursor.at}::timestamptz or t.session_id collate "C" < ${cursor.id})` : sql``}
        and not exists (
          select 1 from trace_turns n
          where n.project_id = t.project_id and n.session_id = t.session_id and (n.ended_at, n.id) > (t.ended_at, t.id)
        )
        ${filter === "failed" ? sql`and t.session_id in (select session_id from failed_sessions)` : sql``}
        ${matches ? sql`and t.session_id in (select session_id from matched_sessions)` : sql``}
      order by t.ended_at desc, t.session_id collate "C" desc
      limit ${limit}`;
  return sql`
    ${filter === "failed" ? failedSessions : sql``}
    ${matches ? matchedSessions(matches, filter === "failed" ? sql`,` : sql`with`) : sql``}
    select h.id, to_char(h.ended_at at time zone 'UTC', ${AT_FORMAT}) as at from (
      (${heads("closed")})
      union all
      (${heads("open")})
    ) h
    order by h.ended_at desc, h.id collate "C" desc
    limit ${limit}`;
}

function lastRunBefore(name: string, projectId: string, sessionTraces: string): SQL {
  return sql`${sql.raw(name)} as (
      select distinct on (r.session_id) r.session_id, coalesce(s.run_failed, s.root_error, false) as failed
      from ${sql.raw(sessionTraces)} r
      join otel_trace_summaries s on s.project_id = ${projectId} and s.trace_id = r.trace_id
      order by r.session_id, s.started_at desc, s.trace_id desc
    )`;
}

interface AggregateBefore {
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

async function rowsBefore(
  projectId: string,
  sessionIds: readonly string[],
  now: Date,
  on: TestDb,
): Promise<SessionListPage["items"]> {
  if (sessionIds.length === 0) return [];
  const aggregates = rowsOf<AggregateBefore>(
    await on.execute(sql`
      with turns as (
        select t.session_id, t.id, t.status, t.started_at, t.ended_at, t.error_count,
          coalesce(
            case when t.turn_key like 'otlp:%' then substr(t.turn_key, ${OTLP_KEY.length + 1}) end,
            (select e.trace_id from trace_turn_steps st
              join trace_events e on e.project_id = st.project_id and e.id = st.trace_event_id
              where st.project_id = t.project_id and st.turn_id = t.id and e.trace_id is not null
              order by st.ordinal limit 1)
          ) as trace_id
        from trace_turns t
        where t.project_id = ${projectId} and t.session_id in (${sql.join(
          sessionIds.map((id) => sql`${id}`),
          sql`, `,
        )})
      ),
      session_traces as (
        select session_id, trace_id from turns where trace_id is not null
        union
        select t.session_id, e.trace_id from turns t
        join trace_turn_steps st on st.project_id = ${projectId} and st.turn_id = t.id
        join trace_events e on e.project_id = st.project_id and e.id = st.trace_event_id
        where e.trace_id is not null
      ),
      traces as (
        select r.session_id, sum(s.input_tokens + s.output_tokens) as tokens, sum(s.cost_usd) as cost
        from session_traces r
        join otel_trace_summaries s on s.project_id = ${projectId} and s.trace_id = r.trace_id
        group by r.session_id
      )
      , ${lastRunBefore("last_run", projectId, "session_traces")}
      select t.session_id as id,
        count(*)::int as turns,
        to_char(min(t.started_at) at time zone 'UTC', ${AT_FORMAT}) as started_at,
        to_char(max(t.ended_at) at time zone 'UTC', ${AT_FORMAT}) as ended_at,
        bool_or(t.status = 'open') as open,
        coalesce(bool_or(l.failed), (array_agg(t.error_count > 0 order by t.ended_at desc, t.id desc))[1], false) as failed,
        max(x.tokens) as tokens,
        max(x.cost) as cost,
        (array_agg(t.trace_id order by t.started_at, t.id))[1] as first_trace,
        (array_agg(t.trace_id order by t.started_at desc, t.id desc))[1] as last_trace
      from turns t
      left join traces x on x.session_id = t.session_id
      left join last_run l on l.session_id = t.session_id
      group by t.session_id`),
  );
  const byId = new Map(aggregates.map((row) => [row.id, row]));
  const asks = await listRunAsks(
    projectId,
    aggregates
      .flatMap((row) => [row.first_trace, row.last_trace])
      .filter((id): id is string => !!id),
    on,
  );
  const askOf = (traceId: string | null) => (traceId ? (asks.get(traceId)?.prompt ?? null) : null);
  const projectPath = `/project/${encodeURIComponent(projectId)}`;
  return sessionIds.flatMap((id) => {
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
