-- RP-1806: why the run's last model call stopped, on the trace rollup. RP-1803/RP-1806: RQL reads the
-- per-run columns of 0120 and this one. CREATE OR REPLACE VIEW keeps the columns of 0065 and their
-- order and adds the new ones at the end, so the grants of 0057 stay. The rows written before 0120
-- have null in them until the sweep cursor is reset (delete from trace_summary_cursor).
ALTER TABLE "otel_trace_summaries" ADD COLUMN "finish_reason" text;--> statement-breakpoint
CREATE OR REPLACE VIEW "rql"."traces" WITH (security_barrier = true) AS
SELECT
  t.trace_id,
  t.started_at,
  t.duration_ms,
  t.has_error,
  t.root_error,
  t.input_tokens,
  t.output_tokens,
  t.cost_usd,
  t.models,
  t.tools,
  t.agents,
  t.mcp_servers,
  t.service_name,
  t.environment,
  t.geo_country,
  t.session_id,
  t.end_user_id AS user_id,
  t.updated_at AS known_at,
  t.properties,
  array(
    SELECT x.workflow_id FROM (
      SELECT tt.workflow_id FROM public.trace_turns tt
      WHERE tt.project_id = t.project_id AND tt.turn_key = 'otlp:' || t.trace_id
        AND tt.workflow_id IS NOT NULL
      UNION
      SELECT tt.workflow_id FROM public.trace_events e
      JOIN public.trace_turn_steps st ON st.project_id = e.project_id AND st.trace_event_id = e.id
      JOIN public.trace_turns tt ON tt.project_id = st.project_id AND tt.id = st.turn_id
      WHERE e.project_id = t.project_id AND e.trace_id = t.trace_id AND tt.workflow_id IS NOT NULL
    ) x ORDER BY x.workflow_id
  )::text[] AS tasks,
  t.tool_calls,
  t.llm_calls,
  t.first_input_tokens,
  t.idle_ms,
  t.max_gap_ms,
  t.finish_reason
FROM public.otel_trace_summaries t
WHERE t.project_id = nullif(current_setting('rql.project_id', true), '')::uuid;
