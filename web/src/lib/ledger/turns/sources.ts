import { type SQL, sql } from "drizzle-orm";
import { onlyReadClient } from "@/lib/platform/clickhouse/only";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { keyList, type ReadDb, selectRows } from "@/lib/platform/clickhouse/write";
import { chTracesOfEvents } from "./clickhouse-reads";

/**
 * The source of a turn (FCI-82): the agent (`agent_key`) and the MCP server (`mcp_server`) its
 * spans ran under, copied from `otel_spans` onto `trace_turns` so Health, Tasks and Intents can
 * read one source with the turns alone.
 *
 * The spans of a turn are the spans of its traces: the trace of an OTLP turn (`otlp:<trace id>`)
 * and the traces of its steps' events. Of those spans:
 * - `mcp_server` is the first root span's MCP server, so a turn that only calls an MCP server as a
 *   client (a child span, `mcp_role = 'consumed'`) is not an MCP server's turn.
 * - `agent_key` is the first root span's agent. When the roots name neither an agent nor an MCP
 *   server (a root that wraps the agent run), it is the agent of the trace's first span that names
 *   one.
 * "First" is by start time, then span id.
 *
 * A turn whose spans name nothing keeps what it has: its spans may have been pruned after a
 * rebuild, and that must not erase a source found before.
 *
 * `backfill-sources.ts` runs it on older turns in small batches.
 */
export async function fillTurnSources(
  db: ReadDb,
  projectId: string,
  turnIds: readonly string[],
): Promise<void> {
  if (turnIds.length === 0) return;
  // ClickHouse is the only store of the spans and the events (`telemetry.clickhouse.only`).
  const client = await onlyReadClient();
  if (client) return fillFromClickHouse(client, db, projectId, turnIds);
  await db.execute(
    turnSourcesUpdate(
      sql`t.project_id = ${projectId}::uuid and t.id in ${keyList(turnIds, "uuid")}`,
    ),
  );
}

/** The update that sets the source of the turns `t` that `scope` selects. */
function turnSourcesUpdate(scope: SQL): SQL {
  return sql`
    with turn_traces as (
      select t.id as turn_id, t.project_id, substr(t.turn_key, 6) as trace_id
      from trace_turns t
      where ${scope} and t.turn_key like 'otlp:%'
      union
      select t.id, t.project_id, e.trace_id
      from trace_turns t
      join trace_turn_steps st on st.turn_id = t.id
      join trace_events e on e.project_id = st.project_id and e.id = st.trace_event_id
      where ${scope} and e.trace_id is not null
    ),
    roots as (
      select x.turn_id,
        (array_agg(s.agent_key order by s.started_at, s.span_id)
          filter (where s.agent_key is not null))[1] as agent_key,
        (array_agg(s.mcp_server order by s.started_at, s.span_id)
          filter (where s.mcp_server is not null))[1] as mcp_server
      from turn_traces x
      join otel_spans s
        on s.project_id = x.project_id and s.trace_id = x.trace_id and s.parent_span_id is null
      group by x.turn_id
    ),
    found as (
      select x.turn_id,
        coalesce(r.agent_key, case when r.mcp_server is null then (
          select s.agent_key
          from turn_traces y
          join otel_spans s on s.project_id = y.project_id and s.trace_id = y.trace_id
          where y.turn_id = x.turn_id and s.agent_key is not null
          order by s.started_at, s.span_id
          limit 1
        ) end) as agent_key,
        r.mcp_server
      from (select distinct turn_id from turn_traces) x
      left join roots r on r.turn_id = x.turn_id
    )
    -- clickhouse-write: ClickHouse holds no turn columns, only each trace's task list (trace_tasks,
    -- from workflow_id), and the source filters read Postgres. The source changes no task.
    update trace_turns tt
    set agent_key = f.agent_key, mcp_server = f.mcp_server
    from found f
    where tt.id = f.turn_id
      and (f.agent_key is not null or f.mcp_server is not null)
      and (tt.agent_key is distinct from f.agent_key or tt.mcp_server is distinct from f.mcp_server)`;
}

type Span = {
  traceId: string;
  root: number;
  agentKey: string | null;
  mcpServer: string | null;
};

/**
 * `fillTurnSources` with the spans and the events in ClickHouse: the same choice as the update of
 * `turnSourcesUpdate`, made on the ClickHouse rows, then one update of the turns in Postgres.
 */
async function fillFromClickHouse(
  client: NonNullable<Awaited<ReturnType<typeof onlyReadClient>>>,
  db: ReadDb,
  projectId: string,
  turnIds: readonly string[],
): Promise<void> {
  const ids = keyList(turnIds, "uuid");
  const turns = await selectRows<{ id: string; turn_key: string }>(
    db,
    sql`select t.id::text as id, t.turn_key from trace_turns t
      where t.project_id = ${projectId}::uuid and t.id in ${ids}`,
  );
  const steps = await selectRows<{ turn_id: string; trace_event_id: string }>(
    db,
    sql`select distinct st.turn_id::text as turn_id, st.trace_event_id::text as trace_event_id
      from trace_turn_steps st
      where st.project_id = ${projectId}::uuid and st.turn_id in ${ids}
        and st.trace_event_id is not null`,
  );
  const eventTraces = await chTracesOfEvents(
    client,
    projectId,
    steps.map((step) => step.trace_event_id),
  );
  const tracesOf = new Map<string, Set<string>>();
  const add = (turnId: string, traceId: string) => {
    const set = tracesOf.get(turnId) ?? new Set<string>();
    set.add(traceId);
    tracesOf.set(turnId, set);
  };
  for (const turn of turns)
    if (turn.turn_key.startsWith("otlp:")) add(turn.id, turn.turn_key.slice(5));
  for (const step of steps) {
    const traceId = eventTraces.get(step.trace_event_id);
    if (traceId) add(step.turn_id, traceId);
  }
  const allTraces = [...new Set([...tracesOf.values()].flatMap((set) => [...set]))];
  if (allTraces.length === 0) return;
  // Only the spans that name an agent or a server count; in start order, then span id.
  const spans = await chRows<Span>(
    client,
    ch`SELECT trace_id AS traceId, parent_span_id IS NULL AS root, agent_key AS agentKey,
        mcp_server AS mcpServer
      FROM spans FINAL
      WHERE project_id = ${projectId} AND trace_id IN ${allTraces}
        AND (agent_key IS NOT NULL OR mcp_server IS NOT NULL)
      ORDER BY started_at, span_id`,
  );
  const found: { turnId: string; agentKey: string | null; mcpServer: string | null }[] = [];
  for (const [turnId, traces] of tracesOf) {
    const own = spans.filter((span) => traces.has(span.traceId));
    const roots = own.filter((span) => Number(span.root) === 1);
    const rootAgent = roots.find((span) => span.agentKey !== null)?.agentKey ?? null;
    const rootServer = roots.find((span) => span.mcpServer !== null)?.mcpServer ?? null;
    const agentKey =
      rootAgent ??
      (rootServer === null ? (own.find((span) => span.agentKey !== null)?.agentKey ?? null) : null);
    if (agentKey !== null || rootServer !== null)
      found.push({ turnId, agentKey, mcpServer: rootServer });
  }
  if (found.length === 0) return;
  await db.execute(sql`
    -- clickhouse-write: ClickHouse holds no turn columns, only each trace's task list (trace_tasks,
    -- from workflow_id), and the source filters read Postgres. The source changes no task.
    update trace_turns tt
    set agent_key = f."agentKey", mcp_server = f."mcpServer"
    from jsonb_to_recordset(${JSON.stringify(found)}::jsonb)
      as f ("turnId" text, "agentKey" text, "mcpServer" text)
    where tt.id = f."turnId"::uuid
      and (tt.agent_key is distinct from f."agentKey" or tt.mcp_server is distinct from f."mcpServer")`);
}
