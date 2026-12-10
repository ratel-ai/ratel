-- The views of RQL in ClickHouse (RTL-2167): one per RQL table, with the names and the RQL types of
-- the Postgres views of the schema `rql` (migrations 0057 to 0123 of Postgres). Each reads its
-- telemetry table with FINAL. A view joins nothing: the columns that Postgres reads from another
-- table come from the lookup views at the end, and the printer joins one only when a query names
-- its columns (`domain/dialect/clickhouse.ts`). SQL SECURITY INVOKER: the user of RQL reads the
-- tables under its own grants and row policies (`clickhouse/access.ts`), never as the definer.
-- {rql_database} and {telemetry_database} are filled in by `clickhouse/migrate.ts`.
CREATE DATABASE IF NOT EXISTS {rql_database} {on_cluster};

CREATE OR REPLACE VIEW {rql_database}.events {on_cluster} SQL SECURITY INVOKER AS
SELECT
  s.trace_id AS trace_id,
  s.span_id AS span_id,
  s.parent_span_id AS parent_span_id,
  s.name AS name,
  multiIf(
    s.span_class = 'llm_call', 'llm_call',
    s.span_class = 'tool', 'tool_call',
    s.span_class = 'ratel_search', 'search',
    s.operation_name IN ('invoke_agent', 'create_agent'), 'agent_run',
    'other'
  ) AS type,
  multiIf(s.status_code = 1, 'ok', s.status_code = 2, 'error', 'unset') AS status,
  s.started_at AS started_at,
  s.ended_at AS ended_at,
  s.duration_ms AS duration_ms,
  s.service_name AS service_name,
  s.operation_name AS operation,
  s.provider_name AS provider,
  s.model AS model,
  s.input_tokens AS input_tokens,
  s.output_tokens AS output_tokens,
  s.cached_tokens AS cached_tokens,
  s.reasoning_tokens AS reasoning_tokens,
  toFloat64(s.cost_usd) AS cost_usd,
  s.agent_key AS agent,
  s.caller_agent_key AS caller_agent,
  s.mcp_server AS mcp_server,
  s.experiment_name AS experiment_name,
  s.experiment_arm AS experiment_arm,
  s.session_id AS session_id,
  s.end_user_id AS user_id,
  s.attributes AS attributes,
  s.properties AS properties
FROM {telemetry_database}.spans AS s FINAL;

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
  t.ttft_ms AS ttft_ms
FROM {telemetry_database}.traces AS t FINAL;

CREATE OR REPLACE VIEW {rql_database}.scores {on_cluster} SQL SECURITY INVOKER AS
SELECT
  sc.scorer_id AS scorer_id,
  sc.trace_id AS trace_id,
  sc.value AS value,
  sc.passed AS passed,
  sc.confidence AS confidence,
  sc.scored_at AS scored_at,
  sc.trace_started_at AS trace_started_at
FROM {telemetry_database}.scores AS sc FINAL;

CREATE OR REPLACE VIEW {rql_database}.sessions {on_cluster} SQL SECURITY INVOKER AS
SELECT
  t.trace_id AS trace_id,
  t.session_id AS session_id,
  t.end_user_id AS user_id,
  t.started_at AS started_at,
  t.duration_ms AS duration_ms,
  t.has_error AS has_error,
  t.input_tokens AS input_tokens,
  t.output_tokens AS output_tokens,
  toFloat64(t.cost_usd) AS cost_usd
FROM {telemetry_database}.traces AS t FINAL
WHERE t.session_id IS NOT NULL;

CREATE OR REPLACE VIEW {rql_database}.users {on_cluster} SQL SECURITY INVOKER AS
SELECT
  t.trace_id AS trace_id,
  t.session_id AS session_id,
  t.end_user_id AS user_id,
  t.started_at AS started_at,
  t.duration_ms AS duration_ms,
  t.has_error AS has_error,
  t.input_tokens AS input_tokens,
  t.output_tokens AS output_tokens,
  toFloat64(t.cost_usd) AS cost_usd
FROM {telemetry_database}.traces AS t FINAL
WHERE t.end_user_id IS NOT NULL;

CREATE OR REPLACE VIEW {rql_database}.prompts {on_cluster} SQL SECURITY INVOKER AS
SELECT
  m.occurred_at AS occurred_at,
  m.provider AS provider,
  m.model AS model,
  m.input_tokens AS input_tokens,
  m.output_tokens AS output_tokens,
  m.skills_tokens + m.tools_tokens + m.history_tokens + m.memory_tokens + m.user_input_tokens
    AS context_tokens,
  m.skills_tokens AS skills_tokens,
  m.tools_tokens AS tools_tokens,
  m.history_tokens AS history_tokens,
  m.memory_tokens AS memory_tokens,
  m.user_input_tokens AS user_input_tokens,
  toFloat64(m.cost_usd) AS cost_usd,
  m.latency_ms AS latency_ms
FROM {telemetry_database}.model_calls AS m FINAL;

CREATE OR REPLACE VIEW {rql_database}.tool_calls {on_cluster} SQL SECURITY INVOKER AS
SELECT
  c.tool AS tool,
  c.status AS status,
  c.duration_ms AS duration_ms,
  c.occurred_at AS occurred_at,
  c.received_at AS known_at,
  c.source AS source,
  c.trace_id AS trace_id,
  c.span_id AS span_id,
  c.mcp_server AS mcp_server,
  c.session_id AS session_id,
  c.end_user_id AS user_id,
  c.environment AS environment
FROM {telemetry_database}.tool_calls AS c FINAL;

-- The lookup views: the columns Postgres reads from another table, one view per table read.

-- `tools` of events: the tools of the span's trace.
CREATE OR REPLACE VIEW {rql_database}.lookup_trace_tools {on_cluster} SQL SECURITY INVOKER AS
SELECT t.trace_id AS trace_id, t.tools AS tools
FROM {telemetry_database}.traces AS t FINAL;

-- `tasks` of events, traces and scores: the tasks the trace ran in.
CREATE OR REPLACE VIEW {rql_database}.lookup_trace_tasks {on_cluster} SQL SECURITY INVOKER AS
SELECT tt.trace_id AS trace_id, tt.tasks AS tasks
FROM {telemetry_database}.trace_tasks AS tt FINAL;

-- `cache_write_tokens` and `finish_reason` of a model call span: the first model call of the span,
-- by its arrival, as Postgres takes it (a null value of that call stays null).
CREATE OR REPLACE VIEW {rql_database}.lookup_llm_calls {on_cluster} SQL SECURITY INVOKER AS
SELECT
  assumeNotNull(m.trace_id) AS trace_id,
  assumeNotNull(m.span_id) AS span_id,
  tupleElement(argMin((m.cache_write_tokens, m.finish_reason), (m.received_at, m.id)), 1)
    AS cache_write_tokens,
  tupleElement(argMin((m.cache_write_tokens, m.finish_reason), (m.received_at, m.id)), 2)
    AS finish_reason
FROM {telemetry_database}.model_calls AS m FINAL
WHERE m.trace_id IS NOT NULL AND m.span_id IS NOT NULL
GROUP BY m.trace_id, m.span_id;

-- The trace columns of scores.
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
  t.properties AS properties
FROM {telemetry_database}.traces AS t FINAL;

-- The scorer columns of scores.
CREATE OR REPLACE VIEW {rql_database}.lookup_scorers {on_cluster} SQL SECURITY INVOKER AS
SELECT c.scorer_id AS scorer_id, c.name AS scorer, c.kind AS scorer_kind
FROM {telemetry_database}.scorers AS c FINAL;
