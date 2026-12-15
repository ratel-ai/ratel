import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { OTLP_MODEL_CALL } from "@/lib/ingest/otlp/derive-model-calls";
import { traceEvents } from "@/lib/ingest/trace-events/schema";
import { traceTurns } from "@/lib/ledger/schema";
import { type ChSql, ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import {
  payloadFilled,
  payloadHas,
  payloadIs,
  payloadText,
  TRACE_EVENTS,
} from "@/lib/readings/trace-event-reads";
import type { SetupCounts } from "@/lib/readings/trace-signals/setup-facts";

/**
 * The counts behind the setup facts, over one run window: per data point, how
 * many rows carried it. Counts only; each read rides the
 * (project, type, event time) index and filters the rest in place.
 */

export type SetupDb = Pick<ReturnType<typeof getDb>, "select">;

const at = sql`coalesce(${traceEvents.occurredAt}, ${traceEvents.receivedAt})`;
const n = (filter?: ReturnType<typeof sql>) =>
  filter ? sql<number>`count(*) filter (where ${filter})::int` : sql<number>`count(*)::int`;

function inWindow(projectId: string, window: { start: Date; end: Date }, types: readonly string[]) {
  return and(
    eq(traceEvents.projectId, projectId),
    inArray(traceEvents.type, [...types]),
    sql`${at} >= ${window.start} and ${at} < ${window.end}`,
  );
}

const BRAINTRUST_IMPORT = sql`${traceEvents.sourceId} = 'braintrust-import'`;

type Client = NonNullable<Awaited<ReturnType<typeof telemetryReadClient>>>;

/** One row of counts from the window's events of these types (ClickHouse, ADR-0025). */
async function chCounts<T extends Record<string, number>>(
  client: Client,
  projectId: string,
  window: { start: Date; end: Date },
  types: readonly string[],
  counts: ChSql,
  where?: ChSql,
): Promise<T | undefined> {
  const [row] = await chRows<T>(
    client,
    ch`SELECT ${counts} FROM ${TRACE_EVENTS}
      WHERE project_id = ${projectId} AND type IN ${[...types]}
        AND event_time >= ${window.start} AND event_time < ${window.end}
        AND (${where ?? ch`1`})`,
  );
  return row;
}

/** `ingest_source is distinct from 'otlp'`: older rows carry no ingest source. */
const NOT_OTLP = ch`ifNull(ingest_source != 'otlp', true)`;

async function otelCountsFromClickHouse(
  client: Client,
  projectId: string,
  window: { start: Date; end: Date },
) {
  const root = ch`${payloadText("root_tool")} = 'true'`;
  const session = ch`${payloadText("has_session")} = 'true'`;
  const tools = await chCounts<Record<string, number>>(
    client,
    projectId,
    window,
    ["invoke_end", "invoke_error"],
    ch`count() AS rows, countIf(${session}) AS session, countIf(end_user_id IS NOT NULL) AS user,
      countIf(${payloadHas("result_empty")}) AS result, countIf(${root}) AS root,
      countIf(${payloadIs("string", "arg_hash")} OR ${payloadIs("string", "sent_arg_hash")}) AS argHash,
      countIf(${root} AND ${session}) AS rootSession,
      countIf(source_id = 'braintrust-import') AS braintrust`,
    ch`ingest_source = 'otlp'`,
  );
  const calls = await chCounts<Record<string, number>>(
    client,
    projectId,
    window,
    [OTLP_MODEL_CALL],
    ch`count() AS rows, countIf(${payloadHas("prompt")}) AS prompt,
      countIf(${payloadHas("menu")}) AS menu,
      countIf(NOT ifNull(session_id = trace_id, session_id IS NULL AND trace_id IS NULL)) AS session,
      countIf(end_user_id IS NOT NULL) AS user,
      countIf(${payloadText("started_by")} = 'system') AS system,
      countIf(source_id = 'braintrust-import') AS braintrust`,
  );
  return { tools, calls };
}

async function otelCounts(projectId: string, window: { start: Date; end: Date }, db: SetupDb) {
  const client = await telemetryReadClient();
  const { tools, calls } = client
    ? await otelCountsFromClickHouse(client, projectId, window)
    : await otelCountsFromPostgres(projectId, window, db);
  return {
    toolRows: Number(tools?.rows ?? 0),
    toolRowsWithSession: Number(tools?.session ?? 0),
    toolRowsWithUser: Number(tools?.user ?? 0),
    toolRowsWithResult: Number(tools?.result ?? 0),
    rootToolRows: Number(tools?.root ?? 0),
    rootToolRowsWithSession: Number(tools?.rootSession ?? 0),
    modelCalls: Number(calls?.rows ?? 0),
    modelCallsWithPrompt: Number(calls?.prompt ?? 0),
    modelCallsWithMenu: Number(calls?.menu ?? 0),
    modelCallsWithSession: Number(calls?.session ?? 0),
    modelCallsWithUser: Number(calls?.user ?? 0),
    modelCallsSystemStarted: Number(calls?.system ?? 0),
    toolRowsWithArgHash: Number(tools?.argHash ?? 0),
    braintrustImportRows: Number(tools?.braintrust ?? 0) + Number(calls?.braintrust ?? 0),
  };
}

async function otelCountsFromPostgres(
  projectId: string,
  window: { start: Date; end: Date },
  db: SetupDb,
) {
  const [tools] = await db
    .select({
      rows: n(),
      session: n(sql`${traceEvents.payload} ->> 'has_session' = 'true'`),
      user: n(sql`${traceEvents.endUserId} is not null`),
      result: n(sql`${traceEvents.payload} ? 'result_empty'`),
      root: n(sql`${traceEvents.payload} ->> 'root_tool' = 'true'`),
      argHash: n(
        sql`jsonb_typeof(${traceEvents.payload} -> 'arg_hash') = 'string' or jsonb_typeof(${traceEvents.payload} -> 'sent_arg_hash') = 'string'`,
      ),
      rootSession: n(
        sql`${traceEvents.payload} ->> 'root_tool' = 'true' and ${traceEvents.payload} ->> 'has_session' = 'true'`,
      ),
      braintrust: n(BRAINTRUST_IMPORT),
    })
    .from(traceEvents)
    .where(
      and(
        inWindow(projectId, window, ["invoke_end", "invoke_error"]),
        eq(traceEvents.ingestSource, "otlp"),
      ),
    );
  const [calls] = await db
    .select({
      rows: n(),
      prompt: n(sql`${traceEvents.payload} ? 'prompt'`),
      menu: n(sql`${traceEvents.payload} ? 'menu'`),
      // A model call's session falls back to its trace id when none was sent.
      session: n(sql`${traceEvents.sessionId} is distinct from ${traceEvents.traceId}`),
      user: n(sql`${traceEvents.endUserId} is not null`),
      system: n(sql`${traceEvents.payload} ->> 'started_by' = 'system'`),
      braintrust: n(BRAINTRUST_IMPORT),
    })
    .from(traceEvents)
    .where(inWindow(projectId, window, [OTLP_MODEL_CALL]));
  return { tools, calls };
}

const SDK_TYPES = [
  "search",
  "skill_search",
  "invoke_start",
  "invoke_end",
  "invoke_error",
  "skill_invoke",
] as const;

async function sdkEventCounts(
  projectId: string,
  window: { start: Date; end: Date },
  db: SetupDb,
): Promise<{
  events: { rows: number; user: number; searches: number; queries: number } | undefined;
  starts: { messages: number } | undefined;
}> {
  const client = await telemetryReadClient();
  if (client) {
    const events = await chCounts<{
      rows: number;
      user: number;
      searches: number;
      queries: number;
    }>(
      client,
      projectId,
      window,
      SDK_TYPES,
      ch`count() AS rows, countIf(end_user_id IS NOT NULL) AS user,
        countIf(type IN ('search', 'skill_search')) AS searches,
        countIf(type IN ('search', 'skill_search') AND query IS NOT NULL) AS queries`,
      NOT_OTLP,
    );
    const starts = await chCounts<{ messages: number }>(
      client,
      projectId,
      window,
      ["turn_start"],
      ch`countIf(${payloadFilled("user_message")}) AS messages`,
      NOT_OTLP,
    );
    return { events, starts };
  }
  const [events] = await db
    .select({
      rows: n(),
      user: n(sql`${traceEvents.endUserId} is not null`),
      searches: n(sql`${traceEvents.type} in ('search', 'skill_search')`),
      queries: n(
        sql`${traceEvents.type} in ('search', 'skill_search') and ${traceEvents.query} is not null`,
      ),
    })
    .from(traceEvents)
    // Older rows carry no ingest source; anything not from OTLP is the SDK's.
    .where(
      and(
        inWindow(projectId, window, SDK_TYPES),
        sql`${traceEvents.ingestSource} is distinct from 'otlp'`,
      ),
    );
  const [starts] = await db
    .select({ messages: n(sql`coalesce(${traceEvents.payload} ->> 'user_message', '') <> ''`) })
    .from(traceEvents)
    .where(
      and(
        inWindow(projectId, window, ["turn_start"]),
        sql`${traceEvents.ingestSource} is distinct from 'otlp'`,
      ),
    );
  return { events, starts };
}

async function sdkCounts(projectId: string, window: { start: Date; end: Date }, db: SetupDb) {
  const { events, starts } = await sdkEventCounts(projectId, window, db);
  const [turns] = await db
    .select({
      rows: n(),
      declared: n(sql`${traceTurns.turnSource} = 'declared'`),
      tools: n(sql`${traceTurns.invokeCount} > 0`),
    })
    .from(traceTurns)
    .where(
      and(
        eq(traceTurns.projectId, projectId),
        eq(traceTurns.lane, "runtime"),
        gte(traceTurns.endedAt, window.start),
        lt(traceTurns.endedAt, window.end),
      ),
    );
  return {
    searches: Number(events?.searches ?? 0),
    searchesWithQuery: Number(events?.queries ?? 0),
    turns: turns?.rows ?? 0,
    declaredTurns: turns?.declared ?? 0,
    turnsWithTools: turns?.tools ?? 0,
    userMessages: Number(starts?.messages ?? 0),
    events: Number(events?.rows ?? 0),
    eventsWithUser: Number(events?.user ?? 0),
  };
}

export async function loadSetupCounts(
  projectId: string,
  window: { start: Date; end: Date },
  db: SetupDb = getDb(),
): Promise<SetupCounts> {
  const [otel, sdk] = await Promise.all([
    otelCounts(projectId, window, db),
    sdkCounts(projectId, window, db),
  ]);
  return { otel, sdk };
}
