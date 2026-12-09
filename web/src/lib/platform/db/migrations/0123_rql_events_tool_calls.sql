-- RP-1811: per-run, cache and tool figures in RQL.
-- rql.events adds, at the end (CREATE OR REPLACE VIEW keeps the columns of 0064 and their order,
-- so the grants of 0057 stay): tools and tasks, the lists of the span's trace, as rql.traces gives
-- them; cache_write_tokens and finish_reason of the model call that ingest stored in public.events
-- for an llm_call span (trace_id + span_id), null on other spans and when the call reported none.
-- Each new column is a scalar subquery: a query that does not read it does not run it.
-- rql.tool_calls is new: one row per finished tool call in public.trace_events (invoke_end or
-- invoke_error with a tool_id), from the SDK (source 'sdk', ingest_source 'runtime') or derived
-- from an OTel tool span (source 'otlp'). Ingest drops an OTel row that duplicates an SDK invoke,
-- so the two never count one call twice. A project that sends only SDK events has rows here. Its
-- time is occurred_at, or received_at when the event has none, as get_tool_call_stats reads it.
CREATE OR REPLACE VIEW "rql"."events" WITH (security_barrier = true) AS
SELECT
  s.trace_id,
  s.span_id,
  s.parent_span_id,
  s.name,
  CASE
    WHEN s.span_class = 'llm_call' THEN 'llm_call'
    WHEN s.span_class = 'tool' THEN 'tool_call'
    WHEN s.span_class = 'ratel_search' THEN 'search'
    WHEN s.operation_name IN ('invoke_agent', 'create_agent') THEN 'agent_run'
    ELSE 'other'
  END AS type,
  CASE s.status_code WHEN 1 THEN 'ok' WHEN 2 THEN 'error' ELSE 'unset' END AS status,
  s.started_at,
  s.ended_at,
  s.duration_ms,
  s.service_name,
  s.operation_name AS operation,
  s.provider_name AS provider,
  s.model,
  s.input_tokens,
  s.output_tokens,
  s.cached_tokens,
  s.reasoning_tokens,
  s.cost_usd,
  s.agent_key AS agent,
  s.caller_agent_key AS caller_agent,
  s.mcp_server,
  s.experiment_name,
  s.experiment_arm,
  s.session_id,
  s.end_user_id AS user_id,
  s.attributes,
  coalesce(s.properties, '{}'::jsonb) AS properties,
  (SELECT t.tools FROM public.otel_trace_summaries t
   WHERE t.project_id = s.project_id AND t.trace_id = s.trace_id) AS tools,
  array(
    SELECT x.workflow_id FROM (
      SELECT tt.workflow_id FROM public.trace_turns tt
      WHERE tt.project_id = s.project_id AND tt.turn_key = 'otlp:' || s.trace_id
        AND tt.workflow_id IS NOT NULL
      UNION
      SELECT tt.workflow_id FROM public.trace_events e
      JOIN public.trace_turn_steps st ON st.project_id = e.project_id AND st.trace_event_id = e.id
      JOIN public.trace_turns tt ON tt.project_id = st.project_id AND tt.id = st.turn_id
      WHERE e.project_id = s.project_id AND e.trace_id = s.trace_id AND tt.workflow_id IS NOT NULL
    ) x ORDER BY x.workflow_id
  )::text[] AS tasks,
  CASE WHEN s.span_class = 'llm_call' THEN (
    SELECT m.cache_write_tokens FROM public.events m
    WHERE m.project_id = s.project_id AND m.trace_id = s.trace_id AND m.span_id = s.span_id
    ORDER BY m.received_at, m.id LIMIT 1
  ) END AS cache_write_tokens,
  CASE WHEN s.span_class = 'llm_call' THEN (
    SELECT m.finish_reason FROM public.events m
    WHERE m.project_id = s.project_id AND m.trace_id = s.trace_id AND m.span_id = s.span_id
    ORDER BY m.received_at, m.id LIMIT 1
  ) END AS finish_reason
FROM public.otel_spans s
WHERE s.project_id = nullif(current_setting('rql.project_id', true), '')::uuid;--> statement-breakpoint
CREATE OR REPLACE VIEW "rql"."tool_calls" WITH (security_barrier = true) AS
SELECT
  e.tool_id AS tool,
  CASE e.type WHEN 'invoke_error' THEN 'error' ELSE 'ok' END AS status,
  e.took_ms AS duration_ms,
  coalesce(e.occurred_at, e.received_at) AS occurred_at,
  e.received_at AS known_at,
  CASE WHEN e.ingest_source = 'runtime' THEN 'sdk' ELSE 'otlp' END AS source,
  e.trace_id,
  e.span_id,
  e.server AS mcp_server,
  e.session_id,
  e.end_user_id AS user_id,
  e.environment
FROM public.trace_events e
WHERE e.project_id = nullif(current_setting('rql.project_id', true), '')::uuid
  AND e.type IN ('invoke_end', 'invoke_error')
  AND e.tool_id IS NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ratel_rql') THEN
    GRANT SELECT ON "rql"."tool_calls" TO ratel_rql;
  ELSE
    RAISE WARNING 'RQL is off: the role ratel_rql does not exist. A superuser must run the DO block of migration 0057_rql_views, then: GRANT SELECT ON rql.tool_calls TO ratel_rql;';
  END IF;
END
$$;
