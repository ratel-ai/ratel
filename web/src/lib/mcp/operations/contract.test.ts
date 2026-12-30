import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { assembleOperations } from "@/lib/mcp/operations";
import { OPERATION_DOMAINS } from "@/lib/mcp/registry";

/**
 * The contract every operation must satisfy, enforced once rather than
 * remembered per pull request.
 *
 * The pinned snapshot at the bottom is the important part: adding an operation
 * fails this test until its `mutates` value is written down here, which forces
 * the read-or-write decision to be made deliberately and reviewed, instead of
 * slipping in because nobody thought about it.
 */
// Every tool any caller can get: the MCP route's list with every switch on, and the Project
// Agent's own toolset, which alone lists the session issue agent tools. The operator's ClickHouse
// tools are left out (the test preload sets a ClickHouse URL): monitoring/clickhouse.test.ts has them.
const operations = [
  ...assembleOperations({
    evals: true,
    sessionIssues: true,
    issueArchive: true,
    harness: true,
    clickhouse: false,
  }),
  ...assembleOperations({ projectAgentToolset: true, sessionIssueAgent: true, clickhouse: false }),
].filter((operation, i, all) => all.findIndex((other) => other.id === operation.id) === i);

test("ids are unique, snake_case, and stable-looking", () => {
  const ids = operations.map((operation) => operation.id);

  assert.equal(new Set(ids).size, ids.length, "operation ids must be unique");
  for (const id of ids) {
    assert.match(id, /^[a-z][a-z0-9_]*$/, `${id} must be snake_case`);
  }
});

test("every operation is discoverable: title, description, known domain", () => {
  for (const operation of operations) {
    assert.ok(operation.title.length > 0, `${operation.id} needs a title`);
    assert.ok(
      operation.description.length > 20,
      `${operation.id} needs a description an agent can match on`,
    );
    assert.ok(
      operation.description.length <= 400,
      `${operation.id} description is too long for a discovery result`,
    );
    assert.ok(
      OPERATION_DOMAINS.includes(operation.domain),
      `${operation.id} has an unknown domain`,
    );
  }
});

test("project- and organization-scoped operations accept an explicit projectId", () => {
  for (const operation of operations) {
    if (operation.scope === "none") continue;
    const shape = (operation.params as unknown as { shape?: Record<string, unknown> }).shape;
    assert.ok(
      shape && "projectId" in shape,
      `${operation.id} is ${operation.scope}-scoped and must declare projectId (OAuth callers must name the target)`,
    );
  }
});

test("every params schema converts to JSON Schema for discovery", () => {
  for (const operation of operations) {
    assert.doesNotThrow(
      () => z.toJSONSchema(operation.params, { io: "input" }),
      `${operation.id} params cannot be published to search_operations`,
    );
  }
});

/** A feature domain keeps its reads and writes together; each write still declares `mutates`. */
const FEATURE_DOMAINS = new Set(["sandboxes", "evals", "repositories", "onboarding"]);

test("write operations are exactly those declaring mutates", () => {
  const mutating = operations
    .filter((operation) => operation.mutates && !FEATURE_DOMAINS.has(operation.domain))
    .map((o) => o.id);
  const inWritesDomain = operations
    .filter((operation) => operation.domain === "writes")
    .map((o) => o.id);

  assert.deepEqual(
    mutating.sort(),
    inWritesDomain.sort(),
    "an operation that mutates must live in the writes domain or a feature domain, and every writes-domain operation mutates",
  );
});

test("read-only assembly drops every mutating operation", () => {
  const readOnly = assembleOperations({ includeWrites: false, clickhouse: false });

  assert.equal(
    readOnly.filter((operation) => operation.mutates).length,
    0,
    "includeWrites: false must leave no write operations reachable",
  );
});

/**
 * Adding a row here is the moment to ask: does this operation change anything?
 * If it does it must say so, and live in the writes domain, because that
 * declaration is what tells a client to warn before running it.
 */
const EXPECTED_CONTRACT: ReadonlyArray<[string, boolean]> = [
  ["list_projects", false],
  ["onboarding_setup_guide", false],
  ["create_project", true],
  ["onboarding_status", false],
  ["onboarding_skip_step", true],
  ["get_project_overview", false],
  ["get_overview", false],
  ["list_overview_changes", false],
  ["change_overview_layout", true],
  ["undo_overview_change", true],
  ["restore_overview_layout", true],
  ["list_skills", false],
  ["get_skill", false],
  ["get_catalog_status", false],
  ["list_declared_tools", false],
  ["list_invoked_tools", false],
  ["list_catalog_overrides", false],
  ["get_trace_health", false],
  ["list_traces", false],
  ["get_trace", false],
  ["list_span_groups", false],
  ["get_span_totals", false],
  ["get_cost_by_day", false],
  ["get_cost_by_tool", false],
  // Per-tool calls, errors and duration from trace_events, SDK and OTel (RP-1805): a read.
  ["get_tool_call_stats", false],
  ["get_traces_ingest_diagnostics", false],
  ["list_calibrations", false],
  ["get_calibration", false],
  ["list_calibration_mismatches", false],
  ["list_tool_cousage", false],
  ["list_tool_transitions", false],
  ["list_intent_tool_usage", false],
  ["list_tool_crafts", false],
  ["get_tool_craft", false],
  ["list_match_quality_runs", false],
  ["get_match_quality_run", false],
  ["get_flag_status", false],
  ["get_quota_status", false],
  ["get_ratel_cloud_status", false],
  ["get_ratel_cloud_simulated", false],
  ["set_ratel_cloud_simulated", true],
  ["get_job_status", false],
  ["get_improvement_signals", false],
  ["list_search_queries_for_skill", false],
  ["create_skill", true],
  ["update_skill", true],
  ["publish_skill", true],
  ["archive_skill", true],
  // Prompts and models (ADR-0019): reads, then the writes the Catalog's pages make.
  ["list_prompts", false],
  ["get_prompt", false],
  ["create_prompt", true],
  ["edit_prompt", true],
  ["publish_prompt", true],
  ["archive_prompt", true],
  ["list_prompt_versions", false],
  ["list_models", false],
  ["get_model", false],
  ["create_model", true],
  ["edit_model", true],
  ["publish_model", true],
  ["archive_model", true],
  ["import_skills", true],
  ["set_catalog_override", true],
  ["generate_tool_crafts", true],
  // UI parity (RC-234): every console page a customer uses has a tool. Reads
  // first, then the writes, each reusing the console's own lib function.
  ["list_runtime_catalog", false],
  ["get_run_summary", false],
  ["get_span", false],
  ["get_trace_conversation", false],
  ["list_spans", false],
  ["list_logs", false],
  ["compare_traces", false],
  ["get_trace_ranking", false],
  ["get_turn", false],
  ["get_run_stats", false],
  ["get_agent_health", false],
  ["list_issue_examples", false],
  ["get_self_corrections", false],
  ["get_session_issues", false],
  ["get_task_economics", false],
  ["get_root_causes", false],
  ["list_intents", false],
  ["get_intent", false],
  ["get_experiment", false],
  ["get_selection", false],
  ["get_quality", false],
  // The Harness optimizer (ADR-0039). A run spends model budget and sandbox runs.
  ["start_harness_run", true],
  ["measure_harness_parts", true],
  ["approve_harness_candidate", true],
  ["withdraw_harness_playbook", true],
  ["list_harness_runs", false],
  ["get_harness_run", false],
  ["get_harness_shares", false],
  // Self-healing: a part that is on spends model budget by itself.
  ["get_harness_settings", false],
  ["change_harness_settings", true],
  ["list_harness_decisions", false],
  ["mark_harness_live", true],
  ["take_back_harness_text", true],
  ["list_description_rewrites", false],
  ["list_ranking_graphs", false],
  ["get_ranking_graph", false],
  ["list_sdk_events", false],
  ["get_sdk_event", false],
  ["list_api_keys", false],
  ["get_sdk_setup", false],
  ["list_shipments", false],
  ["get_lineage", false],
  ["get_analysis_freshness", false],
  ["get_session", false],
  // The MCP servers page (RC-777).
  ["list_mcp_servers", false],
  ["get_mcp_server", false],
  // The Agents page (RC-775).
  ["list_agents", false],
  ["send_agent_message", true],
  ["ask_agent_in_background", true],
  ["ask_agent_interactively", true],
  ["ask_overview", true],
  ["approve_agent_action", true],
  ["deny_agent_action", true],
  ["list_agent_threads", false],
  ["get_agent_thread", false],
  ["send_user_agent_message", true],
  ["list_user_agent_threads", false],
  ["get_user_agent_thread", false],
  ["get_agent_usage", false],
  ["list_agent_cards", false],
  ["get_agent_card", false],
  ["resolve_agent_card", true],
  ["change_agent_card_settings", true],
  ["get_agent_slack_channel", false],
  ["set_agent_slack_channel", true],
  ["get_agent", false],
  // Writes the console offers: hide a slow signal, ask for a reading, review a
  // description rewrite, start a metered quality analysis.
  ["set_health_signal_hidden", true],
  ["set_fix_archived", true],
  ["set_issue_archived", true],
  // The project agent's own investigation record (sessionIssueModel): refused to every other caller.
  ["record_issue_finding", false],
  ["propose_session_issue", false],
  ["request_analysis", true],
  ["review_description_rewrite", true],
  ["run_quality_analysis", true],
  // The improvement loop (RC-43). run_eval mutates: the
  // eval gate (RC-46) records each simulation it runs.
  ["list_tasks", false],
  ["list_trace_properties", false],
  ["get_attribute_mapping", false],
  ["get_task", false],
  ["list_insights", false],
  ["list_fixes", false],
  ["get_fix", false],
  ["get_eval", false],
  ["run_eval", true],
  ["create_experiment", true],
  ["mark_fix_shipped", true],
  // The task and eval-set pages (RC-234).
  ["list_task_simulations", false],
  ["get_fix_eval_set", false],
  ["change_task_scorer", true],
  ["change_task_eval_set", true],
  ["draft_task_test", true],
  ["change_task_simulation", true],
  ["change_fix_eval_set", true],
  ["dismiss_fix", true],
  // Custom monitoring: scorers, alerts and where alerts go (RTL-211). A scorer test may call a
  // model and spend from the budget, so it mutates.
  ["list_scorers", false],
  ["get_scorer", false],
  ["test_scorer", true],
  ["change_scorer", true],
  ["change_trace_property", true],
  ["change_attribute_mapping", true],
  ["list_alerts", false],
  ["get_alert", false],
  ["get_alert_traces", false],
  ["list_incidents", false],
  ["get_incident", false],
  ["change_alert", true],
  ["list_alert_destinations", false],
  ["change_alert_destination", true],
  ["list_slack_channels", false],
  ["get_location_attributes", false],
  // PROTOTYPE: the map views' shapes, app-only.
  ["get_map_shapes", false],
  ["change_location_attributes", true],
  // Custom monitoring: dashboards and the query tool (RTL-212).
  ["describe_monitoring_schema", false],
  ["query_monitoring", false],
  ["list_dashboard_templates", false],
  ["list_dashboards", false],
  ["get_dashboard", false],
  ["show", false],
  ["change_dashboard", true],
  ["import_dashboard", true],
  // RQL over trace data (RTL-325).
  ["describe_rql_schema", false],
  // The attribute keys of the project's spans (RP-1118).
  ["list_attribute_keys", false],
  ["run_rql", false],
  // Ask in words. A draft saves no widget, but it is a model call on the organization's
  // budget and it stores the ask, so it mutates.
  ["draft_widgets", true],
  ["draft_alert", true],
  ["draft_scorer", true],
  ["suggest_prompts", false],
  // Linked GitHub repositories. Linking and unlinking change links.
  ["repository_list", false],
  ["repository_link", true],
  ["repository_unlink", true],
  ["repository_disconnect_installation", true],
  ["repository_setup_status", false],
  ["repository_set_sandbox_path", true],
  ["repository_set_image_source", true],
  ["repository_start_source_build", true],
  ["repository_provision_ci_key", true],
  ["repository_open_setup_pr", true],
  ["code_agent_list", false],
  ["pull_request_check_list", false],
  ["github_event_list", false],
  ["github_commit_get", false],
  ["code_agent_update", true],
  ["code_agent_redetect", true],
  ["code_mcp_server_list", false],
  ["code_mcp_server_update", true],
  // Ratel sandbox (decision `mcp-surface`), behind the `evals` flag. sandbox_run starts a VM run.
  ["sandbox_list", false],
  ["sandbox_get_version", false],
  ["sandbox_run", true],
  ["sandbox_build_list", false],
  ["sandbox_build_start", true],
  ["sandbox_build_set_notify", true],
  ["sandbox_get_run", false],
  // Evals on Ratel sandbox (decision `mcp-surface`), behind the `evals` flag. Evals own their
  // scorers and a dataset (decision `eval-definitions`).
  ["evals_list", false],
  ["evals_get", false],
  ["evals_create", true],
  ["evals_list_cases", false],
  ["evals_get_case", false],
  ["evals_create_case", true],
  ["evals_start_run", true],
  ["evals_list_runs", false],
  ["evals_get_run", false],
  ["evals_get_trial", false],
  ["evals_compare", false],
  ["evals_pin_baseline", true],
  // Datasets, the scorer library and the runs of an eval (decisions `datasets-first-class`,
  // `scorer-library`, `runs-per-eval`).
  ["evals_list_datasets", false],
  ["evals_get_dataset", false],
  ["evals_create_dataset", true],
  ["evals_add_dataset_row", true],
  ["evals_list_scorers", false],
  ["evals_get_history", false],
  ["evals_setup_guide", false],
  // The Datasets and Evals pages (RP-460): remove a row, preview a query, edit an eval, unpin.
  ["evals_remove_dataset_row", true],
  ["evals_preview_dataset", false],
  ["evals_edit", true],
  ["evals_unpin_baseline", true],
  ["evals_target_list", false],
  ["evals_server_list", false],
  ["evals_server_get", false],
  ["evals_server_set_profile", true],
  ["evals_server_permit_host", true],
  ["evals_server_build", true],
  ["evals_server_check", true],
  ["evals_server_suggest_cases", false],
  ["evals_server_create_eval", true],
  // The agent's routines (RTL-459): list and run history read; the rest change a routine.
  ["list_agent_routines", false],
  ["create_agent_routine", true],
  ["change_agent_routine", true],
  ["enable_agent_routine", true],
  ["disable_agent_routine", true],
  ["run_agent_routine", true],
  ["list_agent_routine_runs", false],
  // The agents' memory (RTL-463): list reads; save, change and delete change an item.
  ["list_agent_memory", false],
  ["save_agent_memory", true],
  ["change_agent_memory", true],
  ["delete_agent_memory", true],
  // The open-source edition's Members (ADR-0027): list reads; the rest change a person or a link.
  ["list_members", false],
  ["change_member_role", true],
  ["remove_member", true],
  ["revoke_member_invite", true],
];

test("the operation contract matches the reviewed snapshot", () => {
  const actual = operations.map((operation) => [operation.id, operation.mutates] as const);

  assert.deepEqual(
    [...actual].sort((a, b) => a[0].localeCompare(b[0])),
    [...EXPECTED_CONTRACT].sort((a, b) => a[0].localeCompare(b[0])),
    "Operations changed. Update EXPECTED_CONTRACT, deciding explicitly whether each new operation mutates.",
  );
});

/**
 * A key reaches over MCP only what it reaches over REST: each sandbox and eval tool asks the
 * feature scope of its REST route too (`api-keys/routes.ts`).
 */
const EXPECTED_API_KEY_SCOPES: Readonly<Record<string, string>> = {
  start_harness_run: "evals:write",
  measure_harness_parts: "evals:write",
  list_harness_runs: "evals:read",
  get_harness_run: "evals:read",
  get_harness_shares: "evals:read",
  get_harness_settings: "evals:read",
  list_harness_decisions: "evals:read",
  sandbox_list: "sandboxes:read",
  sandbox_get_version: "sandboxes:read",
  sandbox_run: "sandboxes:run",
  sandbox_get_run: "sandboxes:read",
  evals_list: "evals:read",
  evals_get: "evals:read",
  evals_create: "evals:write",
  evals_list_cases: "evals:read",
  evals_get_case: "evals:read",
  evals_create_case: "evals:write",
  evals_start_run: "evals:write",
  evals_list_runs: "evals:read",
  evals_get_run: "evals:read",
  evals_get_trial: "evals:read",
  evals_compare: "evals:read",
  evals_pin_baseline: "evals:write",
  evals_list_datasets: "evals:read",
  evals_get_dataset: "evals:read",
  evals_create_dataset: "evals:write",
  evals_add_dataset_row: "evals:write",
  evals_list_scorers: "evals:read",
  evals_get_history: "evals:read",
  evals_server_build: "evals:write",
  evals_server_check: "evals:write",
  evals_server_create_eval: "evals:write",
  evals_server_get: "evals:read",
  evals_server_list: "evals:read",
  evals_server_permit_host: "evals:write",
  evals_server_set_profile: "evals:write",
  evals_server_suggest_cases: "evals:read",
  evals_target_list: "evals:read",
  evals_setup_guide: "evals:read",
  evals_remove_dataset_row: "evals:write",
  evals_preview_dataset: "evals:read",
  evals_edit: "evals:write",
  evals_unpin_baseline: "evals:write",
};

test("feature tools ask the API-key scope of their REST route", () => {
  const actual = Object.fromEntries(
    operations.flatMap((operation) =>
      operation.apiKeyScope ? [[operation.id, operation.apiKeyScope]] : [],
    ),
  );
  assert.deepEqual(actual, EXPECTED_API_KEY_SCOPES);
});

/**
 * The tools whose call is an agent's text in the self-telemetry export. A new tool that returns
 * what an agent wrote belongs here: without the mark, its text can leave for the wrong region.
 */
const AGENT_TEXT_TOOLS: readonly string[] = [
  "approve_agent_action",
  "ask_agent_in_background",
  "ask_agent_interactively",
  "ask_overview",
  "change_agent_card_settings",
  "change_agent_memory",
  "change_agent_routine",
  "change_fix_eval_set",
  "change_overview_layout",
  "change_task_eval_set",
  "change_task_scorer",
  "change_task_simulation",
  "create_agent_routine",
  "create_experiment",
  "decide_fix_request",
  "delete_agent_memory",
  "deny_agent_action",
  "disable_agent_routine",
  "dismiss_fix",
  "draft_task_test",
  "draft_widgets",
  "enable_agent_routine",
  "get_agent_card",
  "get_agent_slack_channel",
  "get_agent_thread",
  "get_agent_usage",
  "get_analysis_freshness",
  "get_eval",
  "get_experiment",
  "get_fix",
  "get_fix_eval_set",
  "get_incident",
  "get_lineage",
  "get_overview",
  "get_selection",
  "get_session",
  "get_session_issues",
  "get_task",
  "get_task_economics",
  "get_user_agent_thread",
  "list_agent_cards",
  "list_agent_memory",
  "list_agent_routine_runs",
  "list_agent_routines",
  "list_agent_threads",
  "list_fix_requests",
  "list_fixes",
  "list_incidents",
  "list_insights",
  "list_overview_changes",
  "list_shipments",
  "list_task_simulations",
  "list_tasks",
  "list_user_agent_threads",
  "mark_fix_shipped",
  "open_prompt_edit_pull_request",
  "propose_prompt_edits",
  "propose_session_issue",
  "record_issue_finding",
  "resolve_agent_card",
  "restore_overview_layout",
  "run_agent_routine",
  "run_eval",
  "save_agent_memory",
  "send_agent_message",
  "send_user_agent_message",
  "set_agent_slack_channel",
  "set_fix_archived",
  "set_issue_archived",
  "show",
  "suggest_prompts",
  "test_fix",
  "undo_overview_change",
];

test("the tools that can hold an agent's words are marked, and only they", () => {
  const all = [
    ...assembleOperations({
      evals: true,
      sessionIssues: true,
      issueArchive: true,
      fixRequests: true,
      clickhouse: true,
    }),
    ...assembleOperations({ projectAgentToolset: true, sessionIssueAgent: true }),
  ];
  const marked = new Set(all.filter(({ agentText }) => agentText).map(({ id }) => id));
  assert.deepEqual([...marked].sort(), [...AGENT_TEXT_TOOLS].sort());
});
