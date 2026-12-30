import { and, desc, eq, gte, inArray, isNotNull, lt, lte, sql } from "drizzle-orm";
import { events } from "@/lib/ingest/otlp/schema";
import { traceTurnSteps, traceTurns } from "@/lib/ledger/schema";
import { type ChSql, ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { payloadFilled } from "@/lib/readings/trace-event-reads";
import { HALLUCINATION_RULE_VERSION } from "@/lib/readings/trace-signals/hallucinations/kinds";
import type { StoredAlias } from "@/lib/readings/trace-signals/hallucinations/run";
import { loadTurnReplies } from "@/lib/readings/trace-signals/outcomes/text-queries";
import {
  traceHallucinations,
  traceSignalRuns,
  traceTurnOutcomes,
} from "@/lib/readings/trace-signals/schema";
import type {
  PageCoverage,
  PageFinding,
  ReplyShare,
} from "@/lib/views/health/hallucinations/page-model";

/**
 * The Hallucinations page's reads: the window's findings with the turn they
 * sit in and the call's event (to open it in Traces), how many turns the
 * window holds, and when the reading last ran. Closed values and ids only.
 */

export type PageDb = Pick<ReturnType<typeof getDb>, "select">;

export interface PageWindow {
  from: Date;
  to: Date;
}

/** Findings read at most: a window with more is capped, newest first. */
export const MAX_PAGE_FINDINGS = 10_000;

export async function loadPageFindings(
  projectId: string,
  window: PageWindow,
  db: PageDb = getDb(),
  max: number = MAX_PAGE_FINDINGS,
): Promise<{ findings: PageFinding[]; capped: boolean }> {
  const rows = await db
    .select({
      id: traceHallucinations.id,
      turnId: traceHallucinations.turnId,
      sessionId: traceTurns.sessionId,
      stepOrdinal: traceHallucinations.stepOrdinal,
      // The call's own event, to ring it in Traces; null once the step is gone.
      eventId: traceTurnSteps.traceEventId,
      kind: traceHallucinations.kind,
      toolId: traceHallucinations.toolId,
      requestedToolId: traceHallucinations.requestedToolId,
      evidence: traceHallucinations.evidence,
      repeats: traceHallucinations.repeats,
      worked: traceHallucinations.worked,
      occurredAt: traceHallucinations.occurredAt,
    })
    .from(traceHallucinations)
    .innerJoin(traceTurns, eq(traceTurns.id, traceHallucinations.turnId))
    .leftJoin(
      traceTurnSteps,
      and(
        eq(traceTurnSteps.turnId, traceHallucinations.turnId),
        eq(traceTurnSteps.ordinal, traceHallucinations.stepOrdinal),
      ),
    )
    .where(
      and(
        eq(traceHallucinations.projectId, projectId),
        gte(traceHallucinations.occurredAt, window.from),
        lt(traceHallucinations.occurredAt, window.to),
      ),
    )
    .orderBy(desc(traceHallucinations.occurredAt), desc(traceHallucinations.id))
    .limit(max + 1);
  return { findings: rows.slice(0, max), capped: rows.length > max };
}

/** Closed turns that ended in the window: what the rate is over. */
export async function countWindowTurns(
  projectId: string,
  window: PageWindow,
  db: PageDb = getDb(),
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(traceTurns)
    .where(
      and(
        eq(traceTurns.projectId, projectId),
        eq(traceTurns.status, "closed"),
        gte(traceTurns.endedAt, window.from),
        lt(traceTurns.endedAt, window.to),
      ),
    );
  return row?.n ?? 0;
}

const CALL_EVENT_TYPES = ["invoke_start", "invoke_end", "invoke_error"];

/**
 * The newest captured model calls whose messages are opened to see what the project sends. Each
 * check opens a call's whole message text, so with no tool message to stop at, a whole window took
 * up to 16 s; what a project sends shows in its newest calls.
 */
export const COVERAGE_EVENTS = 500;

/**
 * Whether the window's newest {@link COVERAGE_EVENTS} captured model calls carry a conversation
 * (`replies`), and one with a call's result (`toolContent`: a tool message). One read for both, in
 * the order of `events_project_event_time_idx`.
 */
async function loadMessageContent(
  projectId: string,
  window: PageWindow,
  db: PageDb,
): Promise<Pick<PageCoverage, "replies" | "toolContent">> {
  const eventTime = sql`coalesce(${events.occurredAt}, ${events.receivedAt})`;
  const newest = db
    .select({ messages: sql`${events.payload} -> 'messages'`.as("messages") })
    .from(events)
    .where(
      and(
        eq(events.projectId, projectId),
        sql`${eventTime} >= ${window.from.toISOString()}::timestamptz`,
        sql`${eventTime} < ${window.to.toISOString()}::timestamptz`,
      ),
    )
    .orderBy(sql`${eventTime} desc`)
    .limit(COVERAGE_EVENTS)
    .as("newest");
  const [found] = await db
    .select({
      replies: sql<boolean | null>`bool_or(jsonb_typeof(${newest.messages}) = 'array')`,
      toolContent: sql<boolean | null>`bool_or(${newest.messages} @> '[{"role":"tool"}]'::jsonb)`,
    })
    .from(newest);
  return { replies: found?.replies === true, toolContent: found?.toolContent === true };
}

/**
 * What the window holds for each group's rules to read (`PageCoverage`), as
 * yes or no: the tool name the agent asked for (`requested_tool_id`), an error
 * in words (not just a type id like `tool_error`), the agent's replies, and
 * whether a model read the window's turns (`trace_turn_outcomes.model_version`).
 * A group with nothing to read is not checked, whatever it finds.
 */
export async function loadCoverage(
  projectId: string,
  window: PageWindow,
  db: PageDb = getDb(),
): Promise<PageCoverage> {
  const exists = async (query: Promise<unknown[]>) => (await query).length > 0;
  const client = await telemetryReadClient();
  // Two probes on ClickHouse's `trace_events` (RTL-2267). Only call events carry an asked-for
  // name or an error, and naming their types keeps the read on the (project, type, time) key.
  const chExists = async (condition: ChSql) => {
    try {
      const rows = await chRows<{ one: number }>(
        client,
        ch`SELECT 1 AS one FROM trace_events FINAL
          WHERE project_id = ${projectId} AND type IN ${CALL_EVENT_TYPES}
            AND event_time >= ${window.from} AND event_time < ${window.to} AND ${condition}
          LIMIT 1`,
      );
      return rows.length > 0;
    } catch {
      return false;
    }
  };
  const [requestedToolIds, errorText, modelReads, content] = await Promise.all([
    chExists(ch`JSONHas(payload, 'requested_tool_id')`),
    // Words: a message with spaces, the words ingest kept (`error_text`), or a code made of words
    // (`project_not_found`, which `error-shapes.ts` reads); not a bare type like `404` or `error`.
    chExists(
      ch`(match(ifNull(error_message, ''), '\\s') OR match(ifNull(error_message, ''), '[A-Za-z]_[A-Za-z]')
        OR ${payloadFilled("error_text")})`,
    ),
    exists(
      db
        .select({ one: sql`1` })
        .from(traceTurnOutcomes)
        .where(
          and(
            eq(traceTurnOutcomes.projectId, projectId),
            gte(traceTurnOutcomes.endedAt, window.from),
            lt(traceTurnOutcomes.endedAt, window.to),
            isNotNull(traceTurnOutcomes.modelVersion),
          ),
        )
        .limit(1),
    ),
    loadMessageContent(projectId, window, db),
  ]);
  return { requestedToolIds, errorText, modelReads, ...content };
}

/** Turns read to see whether the agent's replies are sent. */
const REPLY_SAMPLE = 100;

/**
 * Of the window's newest turns with a call, how many carry the agent's reply in words: a turn with
 * none has nothing to hold its reply against, and no reply is read for it. A project can send
 * messages with their text left out, and then no answer was checked whatever the coverage says.
 */
export async function loadReplyShare(
  projectId: string,
  window: PageWindow,
  db: PageDb = getDb(),
): Promise<ReplyShare> {
  const turns = await db
    .select({ id: traceTurns.id })
    .from(traceTurns)
    .where(
      and(
        eq(traceTurns.projectId, projectId),
        eq(traceTurns.status, "closed"),
        gte(traceTurns.endedAt, window.from),
        lt(traceTurns.endedAt, window.to),
        sql`exists (select 1 from ${traceTurnSteps} s where s.turn_id = ${traceTurns.id})`,
      ),
    )
    .orderBy(desc(traceTurns.endedAt), desc(traceTurns.id))
    .limit(REPLY_SAMPLE);
  if (turns.length === 0) return { turns: 0, withReply: 0 };
  const steps = await db
    .select({ turnId: traceTurnSteps.turnId, eventId: traceTurnSteps.traceEventId })
    .from(traceTurnSteps)
    .where(
      and(
        eq(traceTurnSteps.projectId, projectId),
        inArray(
          traceTurnSteps.turnId,
          turns.map(({ id }) => id),
        ),
        lte(traceTurnSteps.ordinal, 3),
      ),
    );
  const events = new Map<string, string[]>();
  for (const step of steps)
    events.set(step.turnId, [...(events.get(step.turnId) ?? []), step.eventId]);
  const replies = await loadTurnReplies(projectId, [...events], db);
  return { turns: turns.length, withReply: replies.size };
}

/** Whether these ranges, joined where they touch, hold the whole window. */
export function covers(
  ranges: ReadonlyArray<{ start: Date; end: Date }>,
  window: PageWindow,
): boolean {
  let read = window.from.getTime();
  for (const { start, end } of [...ranges].sort((a, b) => a.start.getTime() - b.start.getTime())) {
    if (start.getTime() > read) break;
    read = Math.max(read, end.getTime());
  }
  return read >= window.to.getTime();
}

/**
 * Whether full readings with today's rules covered the window. No finding in a window that was
 * never read, or in one read with other rules, is not a rate of 0.
 */
export async function windowWasRead(
  projectId: string,
  window: PageWindow,
  db: PageDb = getDb(),
): Promise<boolean> {
  const found = sql`${traceSignalRuns.summary} -> 'hallucinations'`;
  const runs = await db
    .select({ start: traceSignalRuns.windowStart, end: traceSignalRuns.windowEnd })
    .from(traceSignalRuns)
    .where(
      and(
        eq(traceSignalRuns.projectId, projectId),
        eq(traceSignalRuns.status, "completed"),
        lt(traceSignalRuns.windowStart, window.to),
        gte(traceSignalRuns.windowEnd, window.from),
        sql`(${found} ->> 'ruleVersion')::int = ${HALLUCINATION_RULE_VERSION}`,
        sql`not coalesce((${found} ->> 'partial')::boolean, false)`,
      ),
    );
  return covers(runs, window);
}

/**
 * When the reading last ran in full for the project (the newest completed
 * signal run whose summary carries its counts; null when it never has), the
 * name aliases it left out of the findings, and when a newer run ran out of
 * time before it was done (`partialAt`; null when none did).
 */
export async function loadLastRead(
  projectId: string,
  db: PageDb = getDb(),
): Promise<{ at: Date | null; aliases: StoredAlias[]; partialAt: Date | null }> {
  // A run whose reading failed has no `hallucinations` in its summary; one that ran out of time has `partial`.
  const newestWith = (full: boolean) =>
    db
      .select({ createdAt: traceSignalRuns.createdAt, summary: traceSignalRuns.summary })
      .from(traceSignalRuns)
      .where(
        and(
          eq(traceSignalRuns.projectId, projectId),
          eq(traceSignalRuns.status, "completed"),
          sql`${traceSignalRuns.summary} ? 'hallucinations'`,
          full
            ? sql`not coalesce((${traceSignalRuns.summary} -> 'hallucinations' ->> 'partial')::boolean, false)`
            : undefined,
        ),
      )
      .orderBy(desc(traceSignalRuns.createdAt))
      .limit(1);
  const [[full], [newest]] = await Promise.all([newestWith(true), newestWith(false)]);
  const partialAt =
    newest && (!full || newest.createdAt > full.createdAt) ? newest.createdAt : null;
  if (!full) return { at: null, aliases: [], partialAt };
  const aliases = (full.summary as { hallucinations?: { aliases?: StoredAlias[] } } | null)
    ?.hallucinations?.aliases;
  return { at: full.createdAt, aliases: Array.isArray(aliases) ? aliases : [], partialAt };
}
