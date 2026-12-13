import { type SQL, sql } from "drizzle-orm";
import { keyList, type ReadDb } from "@/lib/platform/clickhouse/write";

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
