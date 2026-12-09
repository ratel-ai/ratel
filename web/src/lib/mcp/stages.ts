import type { Registration } from "@/lib/contracts/registry";
import { editionToolStage } from "@/lib/mcp/operations/edition";
import type { LineageStage } from "@/lib/views/lineage/types";

/**
 * Which stage of the loop (Monitor → Insights → Improve → Ship) each MCP tool
 * belongs to. Published on every tool as `_meta["sh.ratel/stage"]` so a client
 * can group the tool list the way the console groups its navigation.
 *
 * This map is the only place stages are assigned. When the console's stage map
 * (RC-45) moves a surface from one stage to another, edit this map: tool names,
 * schemas and behaviour do not change, so no connected client breaks.
 *
 * `null` marks tools that sit outside the loop (identity, account, catalog
 * authoring). `stages.test.ts` fails when a tool is missing from the map.
 *
 * Owned (ADR-0004): the map names the core's tools. A tool an edition adds
 * (upstream's embedding and Tool Picker usage) carries its own stage, which
 * `toolStage` reads.
 */
export const TOOL_STAGES: Readonly<Record<string, LineageStage | null>> = {
  // Outside the loop: who you are, what you can reach, limits, background jobs.
  whoami: null,
  list_projects: null,
  get_flag_status: null,
  get_quota_status: null,
  get_ratel_cloud_status: null,
  get_ratel_cloud_simulated: null,
  set_ratel_cloud_simulated: null,
  get_job_status: null,
  get_analysis_freshness: null,
  list_api_keys: null,
  get_sdk_setup: null,
  // The open-source organization's people (ADR-0023): account admin, outside the loop.
  list_members: null,
  change_member_role: null,
  remove_member: null,
  revoke_member_invite: null,
  // Linked GitHub repositories (`githubRepositories`): setup, outside the loop.
  repository_list: null,
  repository_link: null,
  repository_unlink: null,
  repository_setup_status: null,
  repository_set_sandbox_path: null,
  repository_provision_ci_key: null,
  repository_open_setup_pr: null,
  repository_set_image_source: null,
  repository_start_source_build: null,
  sandbox_build_list: null,
  sandbox_build_start: null,
  sandbox_build_set_notify: null,
  code_agent_list: null,
  pull_request_check_list: null,
  github_event_list: null,
  github_commit_get: null,
  code_agent_update: null,
  code_agent_redetect: null,

  // Monitor: what the agent did, and whether data is arriving.
  list_tasks: "monitor",
  get_task: "monitor",
  get_project_overview: "monitor",
  get_overview: "monitor",
  list_overview_changes: null,
  list_traces: "monitor",
  get_trace: "monitor",
  get_trace_health: "monitor",
  list_span_groups: "monitor",
  get_span_totals: "monitor",
  get_cost_by_day: "monitor",
  get_cost_by_tool: "monitor",
  get_traces_ingest_diagnostics: "monitor",
  list_declared_tools: "monitor",
  list_invoked_tools: "monitor",
  get_tool_call_stats: "monitor",
  get_catalog_status: "monitor",
  get_run_summary: "monitor",
  get_run_stats: "monitor",
  get_span: "monitor",
  get_trace_conversation: "monitor",
  get_trace_ranking: "monitor",
  list_spans: "monitor",
  list_logs: "monitor",
  compare_traces: "monitor",
  get_turn: "monitor",
  get_session: "monitor",
  get_session_step_content: null,
  change_overview_layout: null,
  undo_overview_change: null,
  restore_overview_layout: null,
  list_sdk_events: "monitor",
  get_sdk_event: "monitor",
  list_mcp_servers: "monitor",
  get_mcp_server: "monitor",
  list_agents: "monitor",
  // The project agent is a helper beside the loop, not a stage of it.
  send_agent_message: null,
  ask_agent_in_background: null,
  ask_agent_interactively: null,
  approve_agent_action: null,
  deny_agent_action: null,
  list_agent_threads: null,
  get_agent_thread: null,
  get_agent_usage: null,
  list_agent_cards: null,
  get_agent_card: null,
  resolve_agent_card: null,
  change_agent_card_settings: null,
  get_agent_slack_channel: null,
  set_agent_slack_channel: null,
  list_agent_routines: null,
  create_agent_routine: null,
  change_agent_routine: null,
  enable_agent_routine: null,
  disable_agent_routine: null,
  run_agent_routine: null,
  list_agent_routine_runs: null,
  list_agent_memory: null,
  save_agent_memory: null,
  change_agent_memory: null,
  delete_agent_memory: null,
  send_user_agent_message: null,
  list_user_agent_threads: null,
  get_user_agent_thread: null,
  get_agent: "monitor",
  list_scorers: "monitor",
  get_scorer: "monitor",
  test_scorer: "monitor",
  change_scorer: "monitor",
  list_alerts: "monitor",
  get_alert: "monitor",
  change_alert: "monitor",
  list_alert_destinations: "monitor",
  change_alert_destination: "monitor",
  list_slack_channels: "monitor",
  get_location_attributes: "monitor",
  change_location_attributes: "monitor",
  list_trace_properties: "monitor",
  change_trace_property: "monitor",
  describe_monitoring_schema: null,
  query_monitoring: "monitor",
  list_dashboards: "monitor",
  list_dashboard_templates: "monitor",
  get_dashboard: "monitor",
  change_dashboard: "monitor",
  import_dashboard: "monitor",
  describe_rql_schema: null,
  list_attribute_keys: "monitor",
  run_rql: "monitor",
  draft_widgets: "monitor",
  suggest_prompts: "monitor",

  // Insights: what the data says is wrong or worth changing.
  list_insights: "insights",
  get_improvement_signals: "insights",
  list_search_queries_for_skill: "insights",
  list_tool_cousage: "insights",
  list_tool_transitions: "insights",
  list_intent_tool_usage: "insights",
  get_agent_health: "insights",
  list_issue_examples: "insights",
  get_self_corrections: "insights",
  list_intents: "insights",
  get_intent: "insights",
  get_quality: "insights",
  set_health_signal_hidden: "insights",
  request_analysis: "insights",

  // Improve: the proposed changes, and checking them before they ship.
  list_fixes: "improve",
  get_fix: "improve",
  run_eval: "improve",
  get_eval: "improve",
  create_experiment: "improve",
  list_match_quality_runs: "improve",
  get_match_quality_run: "improve",
  list_calibrations: "improve",
  get_calibration: "improve",
  list_calibration_mismatches: "improve",
  list_tool_crafts: "improve",
  get_tool_craft: "improve",
  generate_tool_crafts: "improve",
  test_retrieval: "improve",
  list_skills: "improve",
  get_skill: "improve",
  list_catalog_overrides: "improve",
  create_skill: "improve",
  update_skill: "improve",
  archive_skill: "improve",
  import_skills: "improve",
  list_runtime_catalog: "improve",
  list_description_rewrites: "improve",
  run_quality_analysis: "improve",
  list_ranking_graphs: "improve",
  get_ranking_graph: "improve",
  get_experiment: "improve",
  // Ratel sandbox and evals (decision `mcp-surface`): try a version, save cases, compare runs.
  sandbox_list: "improve",
  sandbox_get_version: "improve",
  sandbox_run: "improve",
  sandbox_get_run: "improve",
  evals_list: "improve",
  evals_get: "improve",
  evals_create: "improve",
  evals_list_cases: "improve",
  evals_get_case: "improve",
  evals_create_case: "improve",
  evals_start_run: "improve",
  evals_list_runs: "improve",
  evals_get_run: "improve",
  evals_get_trial: "improve",
  evals_compare: "improve",
  evals_pin_baseline: "improve",
  evals_list_datasets: "improve",
  evals_get_dataset: "improve",
  evals_create_dataset: "improve",
  evals_add_dataset_row: "improve",
  evals_list_scorers: "improve",
  evals_get_history: "improve",
  evals_setup_guide: null,
  evals_remove_dataset_row: "improve",
  evals_preview_dataset: "improve",
  evals_edit: "improve",
  evals_unpin_baseline: "improve",
  get_selection: "improve",
  list_task_simulations: "improve",
  get_fix_eval_set: "improve",
  change_task_scorer: "improve",
  change_task_eval_set: "improve",
  draft_task_test: "improve",
  change_task_simulation: "improve",
  change_fix_eval_set: "improve",
  dismiss_fix: "improve",

  // Ship: changes that go live, and the record that they did.
  set_catalog_override: "ship",
  publish_skill: "ship",
  mark_fix_shipped: "ship",
  review_description_rewrite: "ship",
  list_shipments: "ship",
  get_lineage: "ship",
};

export const STAGE_META_KEY = "sh.ratel/stage";

/**
 * A tool's stage: the map above for a core tool, the tool's own `stage` for one an edition adds
 * (`operations/edition.ts`), null outside the loop or for an unknown tool.
 */
export function toolStage(
  toolId: string,
  registrations?: readonly Registration[],
): LineageStage | null {
  return TOOL_STAGES[toolId] ?? editionToolStage(toolId, registrations) ?? null;
}

/** The `_meta` a tool is published with; empty for tools outside the loop. */
export function stageMeta(
  toolId: string,
  registrations?: readonly Registration[],
): Record<string, unknown> {
  const stage = toolStage(toolId, registrations);
  return stage ? { [STAGE_META_KEY]: stage } : {};
}
