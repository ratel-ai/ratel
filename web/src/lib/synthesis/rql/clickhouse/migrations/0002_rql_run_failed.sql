-- FCI-72: traces adds run_failed, the one failed-run rule (as Postgres migration 0138_rql_run_failed):
-- the root span failed, the customer reported a failure, or the last model call failed. A row with no
-- value falls back to root_error.
CREATE OR REPLACE VIEW {rql_database}.traces {on_cluster} SQL SECURITY INVOKER AS
SELECT
  t.trace_id AS trace_id,
  t.started_at AS started_at,
  t.duration_ms AS duration_ms,
  t.has_error AS has_error,
  t.root_error AS root_error,
  t.input_tokens AS input_tokens,
  t.output_tokens AS output_tokens,
  toFloat64(t.cost_usd) AS cost_usd,
  t.models AS models,
  t.tools AS tools,
  t.agents AS agents,
  t.mcp_servers AS mcp_servers,
  t.service_name AS service_name,
  t.environment AS environment,
  t.geo_country AS geo_country,
  t.session_id AS session_id,
  t.end_user_id AS user_id,
  t.updated_at AS known_at,
  t.properties AS properties,
  t.tool_calls AS tool_calls,
  t.llm_calls AS llm_calls,
  t.first_input_tokens AS first_input_tokens,
  t.idle_ms AS idle_ms,
  t.max_gap_ms AS max_gap_ms,
  t.finish_reason AS finish_reason,
  t.ttft_ms AS ttft_ms,
  ifNull(t.run_failed, ifNull(t.root_error, false)) AS run_failed
FROM {telemetry_database}.traces AS t FINAL;

CREATE OR REPLACE VIEW {rql_database}.lookup_score_traces {on_cluster} SQL SECURITY INVOKER AS
SELECT
  t.trace_id AS trace_id,
  t.session_id AS session_id,
  t.end_user_id AS user_id,
  t.service_name AS service_name,
  t.environment AS environment,
  t.models AS models,
  t.tools AS tools,
  t.agents AS agents,
  t.mcp_servers AS mcp_servers,
  t.has_error AS trace_has_error,
  t.input_tokens AS trace_input_tokens,
  t.output_tokens AS trace_output_tokens,
  toFloat64(t.cost_usd) AS trace_cost_usd,
  t.properties AS properties,
  ifNull(t.run_failed, ifNull(t.root_error, false)) AS trace_run_failed
FROM {telemetry_database}.traces AS t FINAL;
