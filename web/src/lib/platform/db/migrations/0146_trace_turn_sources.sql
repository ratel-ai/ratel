-- FCI-82: the source of each turn (its agent and its MCP server, from its root spans), so Health,
-- Tasks and Intents can read one source. The build fills new turns (`lib/ledger/turns/sources.ts`).
-- The UPDATE below fills the turns stored before: it is the statement of `sources.ts` over every turn.
-- It reads `otel_spans` by (project_id, trace_id) with `otel_spans_project_trace_root_idx`.
ALTER TABLE "trace_turns" ADD COLUMN IF NOT EXISTS "agent_key" text;--> statement-breakpoint
ALTER TABLE "trace_turns" ADD COLUMN IF NOT EXISTS "mcp_server" text;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trace_turns_project_agent_idx" ON "trace_turns" USING btree ("project_id","agent_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trace_turns_project_mcp_server_idx" ON "trace_turns" USING btree ("project_id","mcp_server") WHERE "trace_turns"."mcp_server" is not null;--> statement-breakpoint
with turn_traces as (
  select t.id as turn_id, t.project_id, substr(t.turn_key, 6) as trace_id
  from trace_turns t
  where t.turn_key like 'otlp:%'
  union
  select t.id, t.project_id, e.trace_id
  from trace_turns t
  join trace_turn_steps st on st.turn_id = t.id
  join trace_events e on e.project_id = st.project_id and e.id = st.trace_event_id
  where e.trace_id is not null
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
update trace_turns tt
set agent_key = f.agent_key, mcp_server = f.mcp_server
from found f
where tt.id = f.turn_id
  and (f.agent_key is not null or f.mcp_server is not null)
  and (tt.agent_key is distinct from f.agent_key or tt.mcp_server is distinct from f.mcp_server);
