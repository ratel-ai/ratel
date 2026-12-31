import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { assembleOperations } from "@/lib/mcp/operations";
import { type ContentAccess, OPERATION_DOMAINS } from "@/lib/mcp/registry";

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
 *
 * The third value is what its answer can hold of captured text (`ContentAccess`). `none` and
 * `checked` open the tool to an API key with no content access: read its code first, and add it to
 * `content-marks.integration.test.ts`. When you are not sure, write `required`.
 */
const EXPECTED_CONTRACT: ReadonlyArray<[string, boolean, ContentAccess]> = [
  ["list_projects", false, "none"],
  ["onboarding_setup_guide", false, "none"],
  ["create_project", true, "none"],
  ["onboarding_status", false, "none"],
  ["onboarding_skip_step", true, "none"],
  ["get_project_overview", false, "none"],
  ["get_overview", false, "checked"],
  ["list_overview_changes", false, "none"],
  ["change_overview_layout", true, "none"],
  ["undo_overview_change", true, "none"],
  ["restore_overview_layout", true, "none"],
  ["list_skills", false, "none"],
  ["get_skill", false, "none"],
  ["get_catalog_status", false, "none"],
  ["list_declared_tools", false, "none"],
  ["list_invoked_tools", false, "none"],
  ["list_catalog_overrides", false, "required"],
  ["get_trace_health", false, "none"],
  ["list_traces", false, "checked"],
  ["get_trace", false, "checked"],
  ["list_span_groups", false, "none"],
  ["get_span_totals", false, "none"],
  ["get_cost_by_day", false, "none"],
  ["get_cost_by_tool", false, "none"],
  // Per-tool calls, errors and duration from trace_events, SDK and OTel (RP-1805): a read.
  ["get_tool_call_stats", false, "none"],
  ["get_traces_ingest_diagnostics", false, "none"],
  ["list_calibrations", false, "none"],
  ["get_calibration", false, "required"],
  ["list_calibration_mismatches", false, "required"],
  ["list_tool_cousage", false, "none"],
  ["list_tool_transitions", false, "none"],
  ["list_intent_tool_usage", false, "required"],
  ["list_tool_crafts", false, "required"],
  ["get_tool_craft", false, "required"],
  ["list_match_quality_runs", false, "none"],
  ["get_match_quality_run", false, "required"],
  ["get_flag_status", false, "none"],
  ["get_quota_status", false, "none"],
  ["get_ratel_cloud_status", false, "none"],
  ["get_ratel_cloud_simulated", false, "none"],
  ["set_ratel_cloud_simulated", true, "none"],
  ["get_job_status", false, "checked"],
  ["get_improvement_signals", false, "required"],
  ["list_search_queries_for_skill", false, "required"],
  ["create_skill", true, "none"],
  ["update_skill", true, "none"],
  ["publish_skill", true, "none"],
  ["archive_skill", true, "none"],
  // Prompts and models (ADR-0019): reads, then the writes the Catalog's pages make.
  ["list_prompts", false, "required"],
  ["get_prompt", false, "required"],
  ["create_prompt", true, "none"],
  ["edit_prompt", true, "required"],
  ["publish_prompt", true, "required"],
  ["archive_prompt", true, "required"],
  ["list_prompt_versions", false, "required"],
  ["list_models", false, "none"],
  ["get_model", false, "none"],
  ["create_model", true, "none"],
  ["edit_model", true, "none"],
  ["publish_model", true, "none"],
  ["archive_model", true, "none"],
  ["import_skills", true, "none"],
  ["set_catalog_override", true, "none"],
  ["generate_tool_crafts", true, "none"],
  // UI parity (RC-234): every console page a customer uses has a tool. Reads
  // first, then the writes, each reusing the console's own lib function.
  ["list_runtime_catalog", false, "required"],
  ["get_run_summary", false, "checked"],
  ["get_span", false, "checked"],
  ["get_trace_conversation", false, "checked"],
  ["list_spans", false, "none"],
  ["list_logs", false, "checked"],
  ["compare_traces", false, "none"],
  ["get_trace_ranking", false, "checked"],
  ["get_turn", false, "checked"],
  ["get_run_stats", false, "none"],
  ["get_agent_health", false, "required"],
  ["list_issue_examples", false, "checked"],
  ["get_self_corrections", false, "required"],
  ["get_session_issues", false, "checked"],
  ["get_task_economics", false, "checked"],
  ["get_root_causes", false, "checked"],
  ["list_intents", false, "required"],
  ["get_intent", false, "required"],
  ["get_experiment", false, "none"],
  ["get_selection", false, "checked"],
  ["get_quality", false, "checked"],
  ["list_description_rewrites", false, "required"],
  ["list_ranking_graphs", false, "none"],
  ["get_ranking_graph", false, "required"],
  ["list_sdk_events", false, "checked"],
  ["get_sdk_event", false, "checked"],
  ["list_api_keys", false, "none"],
  ["get_sdk_setup", false, "none"],
  ["list_shipments", false, "required"],
  ["get_lineage", false, "required"],
  ["get_analysis_freshness", false, "none"],
  ["get_session", false, "checked"],
  // The MCP servers page (RC-777).
  ["list_mcp_servers", false, "none"],
  ["get_mcp_server", false, "none"],
  // The Agents page (RC-775).
  ["list_agents", false, "none"],
  ["send_agent_message", true, "required"],
  ["ask_agent_in_background", true, "required"],
  ["ask_agent_interactively", true, "required"],
  ["ask_overview", true, "required"],
  ["approve_agent_action", true, "required"],
  ["deny_agent_action", true, "required"],
  ["list_agent_threads", false, "required"],
  ["get_agent_thread", false, "required"],
  ["send_user_agent_message", true, "checked"],
  ["list_user_agent_threads", false, "checked"],
  ["get_user_agent_thread", false, "checked"],
  ["get_agent_usage", false, "none"],
  ["list_agent_cards", false, "required"],
  ["get_agent_card", false, "required"],
  ["resolve_agent_card", true, "required"],
  ["change_agent_card_settings", true, "none"],
  ["get_agent_slack_channel", false, "none"],
  ["set_agent_slack_channel", true, "none"],
  ["get_agent", false, "none"],
  // Writes the console offers: hide a slow signal, ask for a reading, review a
  // description rewrite, start a metered quality analysis.
  ["set_health_signal_hidden", true, "none"],
  ["set_fix_archived", true, "none"],
  ["set_issue_archived", true, "none"],
  // The project agent's own investigation record (sessionIssueModel): refused to every other caller.
  ["record_issue_finding", false, "none"],
  ["propose_session_issue", false, "none"],
  ["request_analysis", true, "none"],
  ["review_description_rewrite", true, "required"],
  ["run_quality_analysis", true, "none"],
  // The improvement loop (RC-43). run_eval mutates: the
  // eval gate (RC-46) records each simulation it runs.
  ["list_tasks", false, "required"],
  ["list_trace_properties", false, "none"],
  ["get_attribute_mapping", false, "none"],
  ["get_task", false, "required"],
  ["list_insights", false, "required"],
  ["list_fixes", false, "required"],
  ["get_fix", false, "required"],
  ["get_eval", false, "required"],
  ["run_eval", true, "required"],
  ["create_experiment", true, "required"],
  ["mark_fix_shipped", true, "required"],
  // The task and eval-set pages (RC-234).
  ["list_task_simulations", false, "required"],
  ["get_fix_eval_set", false, "required"],
  ["change_task_scorer", true, "required"],
  ["change_task_eval_set", true, "required"],
  ["draft_task_test", true, "required"],
  ["change_task_simulation", true, "required"],
  ["change_fix_eval_set", true, "required"],
  ["dismiss_fix", true, "none"],
  // Custom monitoring: scorers, alerts and where alerts go (RTL-211). A scorer test may call a
  // model and spend from the budget, so it mutates.
  ["list_scorers", false, "none"],
  ["get_scorer", false, "none"],
  ["test_scorer", true, "required"],
  ["change_scorer", true, "required"],
  ["change_trace_property", true, "none"],
  ["change_attribute_mapping", true, "required"],
  ["list_alerts", false, "checked"],
  ["get_alert", false, "checked"],
  ["get_alert_traces", false, "none"],
  ["list_incidents", false, "none"],
  ["get_incident", false, "checked"],
  ["change_alert", true, "checked"],
  ["list_alert_destinations", false, "none"],
  ["change_alert_destination", true, "none"],
  ["list_slack_channels", false, "none"],
  ["get_location_attributes", false, "none"],
  // PROTOTYPE: the map views' shapes, app-only.
  ["get_map_shapes", false, "none"],
  ["change_location_attributes", true, "none"],
  // Custom monitoring: dashboards and the query tool (RTL-212).
  ["describe_monitoring_schema", false, "none"],
  ["query_monitoring", false, "checked"],
  ["list_dashboard_templates", false, "none"],
  ["list_dashboards", false, "none"],
  ["get_dashboard", false, "checked"],
  ["show", false, "checked"],
  ["change_dashboard", true, "none"],
  ["import_dashboard", true, "none"],
  // RQL over trace data (RTL-325).
  ["describe_rql_schema", false, "none"],
  // The attribute keys of the project's spans (RP-1118).
  ["list_attribute_keys", false, "checked"],
  ["run_rql", false, "checked"],
  // Ask in words. A draft saves no widget, but it is a model call on the organization's
  // budget and it stores the ask, so it mutates.
  ["draft_widgets", true, "required"],
  ["draft_alert", true, "none"],
  ["draft_scorer", true, "none"],
  ["suggest_prompts", false, "none"],
  // Linked GitHub repositories. Linking and unlinking change links.
  ["repository_list", false, "none"],
  ["repository_link", true, "none"],
  ["repository_unlink", true, "none"],
  ["repository_disconnect_installation", true, "none"],
  ["repository_setup_status", false, "none"],
  ["repository_set_sandbox_path", true, "none"],
  ["repository_set_image_source", true, "none"],
  ["repository_start_source_build", true, "none"],
  ["repository_provision_ci_key", true, "none"],
  ["repository_open_setup_pr", true, "none"],
  ["code_agent_list", false, "required"],
  ["pull_request_check_list", false, "required"],
  ["github_event_list", false, "none"],
  ["github_commit_get", false, "required"],
  ["code_agent_update", true, "none"],
  ["code_agent_redetect", true, "none"],
  ["code_mcp_server_list", false, "none"],
  ["code_mcp_server_update", true, "none"],
  // Ratel sandbox (decision `mcp-surface`), behind the `evals` flag. sandbox_run starts a VM run.
  ["sandbox_list", false, "none"],
  ["sandbox_get_version", false, "required"],
  ["sandbox_run", true, "checked"],
  ["sandbox_build_list", false, "required"],
  ["sandbox_build_start", true, "none"],
  ["sandbox_build_set_notify", true, "none"],
  ["sandbox_get_run", false, "checked"],
  // Evals on Ratel sandbox (decision `mcp-surface`), behind the `evals` flag. Evals own their
  // scorers and a dataset (decision `eval-definitions`).
  ["evals_list", false, "required"],
  ["evals_get", false, "required"],
  ["evals_create", true, "required"],
  ["evals_list_cases", false, "checked"],
  ["evals_get_case", false, "checked"],
  ["evals_create_case", true, "required"],
  ["evals_start_run", true, "required"],
  ["evals_list_runs", false, "none"],
  ["evals_get_run", false, "required"],
  ["evals_get_trial", false, "required"],
  ["evals_compare", false, "required"],
  ["evals_pin_baseline", true, "none"],
  // Datasets, the scorer library and the runs of an eval (decisions `datasets-first-class`,
  // `scorer-library`, `runs-per-eval`).
  ["evals_list_datasets", false, "required"],
  ["evals_get_dataset", false, "required"],
  ["evals_create_dataset", true, "required"],
  ["evals_add_dataset_row", true, "required"],
  ["evals_list_scorers", false, "required"],
  ["evals_get_history", false, "required"],
  ["evals_setup_guide", false, "none"],
  // The Datasets and Evals pages (RP-460): remove a row, preview a query, edit an eval, unpin.
  ["evals_remove_dataset_row", true, "none"],
  ["evals_preview_dataset", false, "checked"],
  ["evals_edit", true, "required"],
  ["evals_unpin_baseline", true, "none"],
  ["evals_target_list", false, "none"],
  ["evals_server_list", false, "none"],
  ["evals_server_get", false, "checked"],
  ["evals_server_set_profile", true, "none"],
  ["evals_server_permit_host", true, "none"],
  ["evals_server_build", true, "none"],
  ["evals_server_check", true, "none"],
  ["evals_server_suggest_cases", false, "checked"],
  ["evals_server_create_eval", true, "none"],
  // The agent's routines (RTL-459): list and run history read; the rest change a routine.
  ["list_agent_routines", false, "required"],
  ["create_agent_routine", true, "required"],
  ["change_agent_routine", true, "required"],
  ["enable_agent_routine", true, "required"],
  ["disable_agent_routine", true, "required"],
  ["run_agent_routine", true, "required"],
  ["list_agent_routine_runs", false, "required"],
  // The agents' memory (RTL-463): list reads; save, change and delete change an item.
  ["list_agent_memory", false, "required"],
  ["save_agent_memory", true, "required"],
  ["change_agent_memory", true, "required"],
  ["delete_agent_memory", true, "required"],
  // The open-source edition's Members (ADR-0027): list reads; the rest change a person or a link.
  ["list_members", false, "none"],
  ["change_member_role", true, "none"],
  ["remove_member", true, "none"],
  ["revoke_member_invite", true, "none"],
];

test("the operation contract matches the reviewed snapshot", () => {
  const actual = operations.map(
    (operation) => [operation.id, operation.mutates, operation.contentAccess] as const,
  );

  assert.deepEqual(
    [...actual].sort((a, b) => a[0].localeCompare(b[0])),
    [...EXPECTED_CONTRACT].sort((a, b) => a[0].localeCompare(b[0])),
    "Operations changed. Update EXPECTED_CONTRACT, deciding explicitly whether each new operation mutates and what it can give of captured text.",
  );
});

/**
 * A key reaches over MCP only what it reaches over REST: each sandbox and eval tool asks the
 * feature scope of its REST route too (`api-keys/routes.ts`).
 */
const EXPECTED_API_KEY_SCOPES: Readonly<Record<string, string>> = {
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
