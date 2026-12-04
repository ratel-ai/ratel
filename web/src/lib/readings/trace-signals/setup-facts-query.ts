import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { OTLP_MODEL_CALL } from "@/lib/ingest/otlp/derive-model-calls";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import { traceEvents } from "@/lib/ingest/trace-events/schema";
import { traceTurns } from "@/lib/ledger/schema";
import { getDb } from "@/lib/platform/db/client";
import type { SetupCounts, SpanShapeCounts } from "@/lib/readings/trace-signals/setup-facts";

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

async function otelCounts(
  projectId: string,
  window: { start: Date; end: Date },
  db: SetupDb,
  spanShapes: boolean,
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
  return {
    toolRows: tools?.rows ?? 0,
    toolRowsWithSession: tools?.session ?? 0,
    toolRowsWithUser: tools?.user ?? 0,
    toolRowsWithResult: tools?.result ?? 0,
    rootToolRows: tools?.root ?? 0,
    rootToolRowsWithSession: tools?.rootSession ?? 0,
    modelCalls: calls?.rows ?? 0,
    modelCallsWithPrompt: calls?.prompt ?? 0,
    modelCallsWithMenu: calls?.menu ?? 0,
    modelCallsWithSession: calls?.session ?? 0,
    modelCallsWithUser: calls?.user ?? 0,
    modelCallsSystemStarted: calls?.system ?? 0,
    toolRowsWithArgHash: tools?.argHash ?? 0,
    braintrustImportRows: (tools?.braintrust ?? 0) + (calls?.braintrust ?? 0),
    // Project profiles' counts (RTL-410): off, the spans are not read, as before.
    ...(spanShapes ? { spans: await spanShapeCounts(projectId, window, db) } : {}),
  };
}

const RUN_ATTRS = sql`array['ratel.run.outcome', 'ratel.run.tool_calls', 'ratel.run.tool_errors', 'ratel.run.place']`;

/**
 * The shape of the window's stored spans (RTL-410): roots, agent roots and
 * their asks, `ratel.run.*` on roots, Ratel searches and tool spans naming
 * their agent. One pass over the project's spans by start time
 * (`otel_spans_project_started_trace_idx`). Counts only.
 */
async function spanShapeCounts(
  projectId: string,
  window: { start: Date; end: Date },
  db: SetupDb,
): Promise<SpanShapeCounts> {
  const root = sql`${otelSpans.parentSpanId} is null`;
  const agentRoot = sql`${root} and ${otelSpans.operationName} = 'invoke_agent'`;
  const tool = sql`${otelSpans.operationName} = 'execute_tool'`;
  const search = sql`${otelSpans.spanClass} = 'ratel_search'`;
  const [row] = await db
    .select({
      roots: n(root),
      agentRoots: n(agentRoot),
      agentRootsWithAsk: n(sql`${agentRoot} and ${otelSpans.attributes} ? 'gen_ai.input.messages'`),
      rootsWithRunOutcome: n(sql`${root} and ${otelSpans.attributes} ? 'ratel.run.outcome'`),
      rootsWithRunAttrs: n(sql`${root} and ${otelSpans.attributes} ?| ${RUN_ATTRS}`),
      searchSpans: n(search),
      searchSpansWithQuery: n(sql`${search} and ${otelSpans.searchQuery} is not null`),
      toolSpans: n(tool),
      toolSpansWithAgentName: n(sql`${tool} and ${otelSpans.attributes} ? 'gen_ai.agent.name'`),
    })
    .from(otelSpans)
    .where(
      and(
        eq(otelSpans.projectId, projectId),
        gte(otelSpans.startedAt, window.start),
        lt(otelSpans.startedAt, window.end),
      ),
    );
  return {
    roots: row?.roots ?? 0,
    agentRoots: row?.agentRoots ?? 0,
    agentRootsWithAsk: row?.agentRootsWithAsk ?? 0,
    rootsWithRunOutcome: row?.rootsWithRunOutcome ?? 0,
    rootsWithRunAttrs: row?.rootsWithRunAttrs ?? 0,
    searchSpans: row?.searchSpans ?? 0,
    searchSpansWithQuery: row?.searchSpansWithQuery ?? 0,
    toolSpans: row?.toolSpans ?? 0,
    toolSpansWithAgentName: row?.toolSpansWithAgentName ?? 0,
  };
}

const SDK_TYPES = [
  "search",
  "skill_search",
  "invoke_start",
  "invoke_end",
  "invoke_error",
  "skill_invoke",
] as const;

async function sdkCounts(projectId: string, window: { start: Date; end: Date }, db: SetupDb) {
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
  const [starts] = await db
    .select({ messages: n(sql`coalesce(${traceEvents.payload} ->> 'user_message', '') <> ''`) })
    .from(traceEvents)
    .where(
      and(
        inWindow(projectId, window, ["turn_start"]),
        sql`${traceEvents.ingestSource} is distinct from 'otlp'`,
      ),
    );
  return {
    searches: events?.searches ?? 0,
    searchesWithQuery: events?.queries ?? 0,
    turns: turns?.rows ?? 0,
    declaredTurns: turns?.declared ?? 0,
    turnsWithTools: turns?.tools ?? 0,
    userMessages: starts?.messages ?? 0,
    events: events?.rows ?? 0,
    eventsWithUser: events?.user ?? 0,
  };
}

export async function loadSetupCounts(
  projectId: string,
  window: { start: Date; end: Date },
  db: SetupDb = getDb(),
  /** `projectProfiles` on: count the shape of the stored spans too (the profile reads it). */
  { spanShapes = false }: { spanShapes?: boolean } = {},
): Promise<SetupCounts> {
  const [otel, sdk] = await Promise.all([
    otelCounts(projectId, window, db, spanShapes),
    sdkCounts(projectId, window, db),
  ]);
  return { otel, sdk };
}
