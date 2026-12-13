-- FCI-72: rql.traces adds run_failed, the one failed-run rule (`runFailed`: the root span failed, the
-- customer reported a failure, or the last model call failed), so RQL's `where run_failed` and the
-- form's `status: failed` filter keep the same runs. Rows from before 0126 fall back to root_error,
-- as `runFailedSql` reads them. CREATE OR REPLACE VIEW keeps the columns of 0122 and their order, so
-- the grants of 0057 stay. rql.scores adds trace_run_failed, the same rule for a score's trace (false
-- when the trace is gone, as the form's filter reads it). No backfill.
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
  t.finish_reason,
  t.ttft_ms,
  coalesce(t.run_failed, t.root_error, false) AS run_failed
FROM public.otel_trace_summaries t
WHERE t.project_id = nullif(current_setting('rql.project_id', true), '')::uuid;--> statement-breakpoint
CREATE OR REPLACE VIEW "rql"."scores" WITH (security_barrier = true) AS
SELECT
  sc.scorer_id::text AS scorer_id,
  c.name AS scorer,
  c.kind AS scorer_kind,
  sc.trace_id,
  sc.value,
  sc.passed,
  sc.confidence,
  sc.scored_at,
  sc.trace_started_at,
  t.session_id,
  t.end_user_id AS user_id,
  t.service_name,
  t.environment,
  t.models,
  t.tools,
  t.agents,
  t.mcp_servers,
  t.has_error AS trace_has_error,
  t.input_tokens AS trace_input_tokens,
  t.output_tokens AS trace_output_tokens,
  t.cost_usd AS trace_cost_usd,
  coalesce(t.properties, '{}'::jsonb) AS properties,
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
  coalesce(t.run_failed, t.root_error, false) AS trace_run_failed
FROM public.trace_scores sc
JOIN public.trace_scorers c ON c.id = sc.scorer_id AND c.project_id = sc.project_id
LEFT JOIN public.otel_trace_summaries t
  ON t.project_id = sc.project_id AND t.trace_id = sc.trace_id
WHERE sc.project_id = nullif(current_setting('rql.project_id', true), '')::uuid;
