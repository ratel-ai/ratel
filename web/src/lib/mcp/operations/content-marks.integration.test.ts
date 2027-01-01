import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { resetConfigForTests } from "@/config";
import type { McpAuthContext } from "@/lib/mcp/auth";
import type { DispatchResult } from "@/lib/mcp/dispatch";
import type { McpOperation } from "@/lib/mcp/registry";
import { API_KEY_SCOPES } from "@/lib/platform/api-keys/scopes";
import { CLICKHOUSE_SKIP } from "@/lib/platform/clickhouse/test-support";
import { type getDb, setDbForTest } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  INCIDENT,
  MARKER,
  type Marked,
  markedProject,
  ORG,
  SEARCH_EVENT,
  SELECTION,
  SESSION,
  TOOL_SPAN,
  TRACE,
} from "./content-marks.test-support";

/**
 * The tools that an API key with no content access can call (`contentAccess` `none` and `checked`)
 * give it no captured text: each place that stores captured text holds a marker, and no answer has
 * one. The same call of a key with access must succeed, and for a `checked` tool it must show a
 * marker: so a call that reads nothing does not pass.
 */

type Params = Record<string, unknown>;

const PERSON = "Refuses each API key: only a signed-in person or an admin calls it.";
const GITHUB = "Needs a linked GitHub repository.";
const SANDBOX = "Needs a sandbox version, a run on it or an MCP server.";
const MODEL = "Needs a model.";
const SAME_ID = "Needs an open issue or fix, and answers with the id of the call.";

/** Open tools that no call here covers, and why. Their marks come from a reading of the code. */
const BY_HAND: Readonly<Record<string, string>> = {
  change_location_attributes: PERSON,
  change_member_role: PERSON,
  change_overview_layout: PERSON,
  create_project: PERSON,
  evals_server_permit_host: PERSON,
  get_user_agent_thread: PERSON,
  list_members: PERSON,
  list_overview_changes: PERSON,
  list_user_agent_threads: PERSON,
  remove_member: PERSON,
  restore_overview_layout: PERSON,
  revoke_member_invite: PERSON,
  send_user_agent_message: PERSON,
  set_agent_slack_channel: PERSON,
  undo_overview_change: PERSON,
  change_trace_property: PERSON,
  code_agent_redetect: GITHUB,
  code_agent_update: GITHUB,
  code_mcp_server_update: GITHUB,
  repository_disconnect_installation: GITHUB,
  repository_link: GITHUB,
  repository_open_setup_pr: GITHUB,
  repository_provision_ci_key: GITHUB,
  repository_set_image_source: GITHUB,
  repository_set_sandbox_path: GITHUB,
  repository_start_source_build: GITHUB,
  repository_unlink: GITHUB,
  sandbox_build_set_notify: GITHUB,
  sandbox_build_start: GITHUB,
  evals_pin_baseline: SANDBOX,
  evals_server_build: SANDBOX,
  evals_server_check: SANDBOX,
  evals_server_create_eval: SANDBOX,
  evals_server_get: SANDBOX,
  evals_server_set_profile: SANDBOX,
  evals_server_suggest_cases: SANDBOX,
  evals_unpin_baseline: SANDBOX,
  sandbox_run: SANDBOX,
  set_ratel_cloud_simulated: "Needs a connection to Ratel Cloud, and answers with a switch.",
  draft_alert: MODEL,
  draft_scorer: MODEL,
  run_quality_analysis: MODEL,
  dismiss_fix: SAME_ID,
  set_fix_archived: SAME_ID,
  set_health_signal_hidden: SAME_ID,
  set_issue_archived: SAME_ID,
  change_alert_destination: "Needs Slack or a webhook.",
  get_experiment: "Needs a comparison of two arms.",
  get_mcp_server: "Needs the calls of an MCP server.",
  request_analysis: "Needs a request of Next, and answers with ids of jobs.",
  run_rql: "monitoring/rql-content.integration.test.ts calls it.",
};
/** `checked` tools whose text the sample project does not hold: the call runs, without the control. */
const NO_CONTROL: Readonly<Record<string, string>> = {
  get_quality: "Needs a judged search: quality.test.ts reads one.",
  get_root_causes: "Needs a failed task: root-causes.test.ts reads one.",
  get_session_issues: "Needs an issue with evidence: health.test.ts reads one.",
  get_task_economics: "Needs tasks by intent: task-economics.test.ts reads them.",
  list_issue_examples: "Needs an issue with a search: health.test.ts reads one.",
  query_monitoring: "monitoring/rql-content.integration.test.ts reads each kind.",
};

const organization = { id: ORG, slug: "acme", effectivePlan: "pro" };
const metric = {
  version: 1,
  kind: "metric",
  measures: [{ measure: "trace_count", aggregation: "count" }],
};
const names = { version: 1, kind: "clusters", view: "asks", clusters: ["zqmark.picked"] };

let marked: Marked;
let operations: McpOperation[];
let call: (id: string, params: Params, auth: McpAuthContext) => Promise<DispatchResult>;
let full: McpAuthContext;
let restore: () => void;
/** The params that make each read tell something, or a list of them. A tool that is not here takes none. */
let reading: Record<string, Params | Params[]>;
/** The changes that a key makes, in order. */
let writing: [string, Params][];
const saved = { ...process.env };

before(async () => {
  if (CLICKHOUSE_SKIP) return;
  process.env.TRACE_TURNS_IDLE_CLOSE_MS = "1000";
  resetConfigForTests();
  const client = await createMigratedPGlite();
  const db = drizzle(client, { schema }) as unknown as ReturnType<typeof getDb>;
  restore = setDbForTest(db);
  marked = await markedProject(client, db);
  process.env.RATEL_EXPERIMENTAL_FEATURES = "1";
  process.env.FF_EVALS = "1";
  resetConfigForTests();
  const { assembleOperations } = await import("@/lib/mcp/operations");
  const { dispatchOperation } = await import("@/lib/mcp/dispatch");
  const { buildRegistry } = await import("@/lib/mcp/registry");
  operations = assembleOperations({
    evals: true,
    sessionIssues: true,
    issueArchive: true,
    fixRequests: true,
    clickhouse: false,
  });
  const registry = buildRegistry(operations);
  full = {
    kind: "api-key",
    projectId: marked.projectId,
    apiKeyId: "key",
    scopes: ["*"],
    organization,
  };
  call = (id, params, auth) =>
    dispatchOperation(id, params, {
      registry,
      auth,
      forView: true,
      onHold: async () => false,
    });
  await prepare();
});

after(() => {
  restore?.();
  for (const name of ["TRACE_TURNS_IDLE_CLOSE_MS", "RATEL_EXPERIMENTAL_FEATURES", "FF_EVALS"])
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  resetConfigForTests();
});

/** Every scope but `content:read`. */
const withoutScope = () =>
  ({
    ...full,
    scopes: API_KEY_SCOPES.filter((scope) => scope !== "content:read"),
  }) as McpAuthContext;

const markersIn = (result: DispatchResult | DispatchResult[]) => [
  ...new Set(JSON.stringify(result).match(MARKER) ?? []),
];

/** The rows that only a tool makes, then the params that name them. */
async function prepare(): Promise<void> {
  const { id } = marked;
  const made = async (tool: string, params: Params, key: string) => {
    const result = await call(tool, params, full);
    assert.ok(result.ok, `${tool}: ${JSON.stringify(result)}`);
    return JSON.stringify(result.data).match(new RegExp(`"${key}":"([0-9a-f-]{36})"`))?.[1];
  };
  const layout = { x: 0, y: 0, w: 6, h: 6 };
  const dashboardId = await made(
    "import_dashboard",
    {
      document: {
        type: "ratel.dashboard",
        version: 1,
        name: "Kinds",
        widgets: [
          { title: "Asks", chart: "clusters", query: names, layout },
          { title: "Traces", chart: "number", query: metric, layout: { ...layout, x: 6 } },
        ],
      },
    },
    "dashboardId",
  );
  const alertId = await id("alert_rules");
  const skillId = await made(
    "create_skill",
    { skill: { name: "a-skill", description: "A skill", body: "Do it" } },
    "id",
  );
  const modelId = await made(
    "create_model",
    { name: "a-model", provider: "openai", model: "gpt-5" },
    "id",
  );
  const dataset = await made("evals_create_dataset", { name: "rows", kind: "fixed" }, "datasetId");
  const caseId = await made(
    "evals_add_dataset_row",
    {
      dataset,
      name: "zqmark.eval.name",
      values: { input: "zqmark.eval.input", expectedOutput: "zqmark.eval.expected" },
    },
    "rowId",
  );
  const turnId = await id("trace_turns", "id", `session_id = '${SESSION}'`);
  const trace = { traceId: TRACE };
  reading = {
    get_skill: { skillId },
    get_model: { modelId },
    list_traces: { includeDetails: true, includeFacets: true },
    get_trace: trace,
    get_run_summary: trace,
    get_span: { ...trace, spanId: TOOL_SPAN },
    get_trace_conversation: trace,
    get_trace_ranking: trace,
    compare_traces: {
      traceIdA: TRACE,
      traceIdB: await id("events", "trace_id", `trace_id <> '${TRACE}'`),
    },
    get_turn: { turnId },
    get_agent: { agent: "marked" },
    list_issue_examples: { issueIds: [await id("trace_signals")] },
    get_selection: { selectionId: SELECTION },
    get_root_causes: { windowDays: 30 },
    get_session_issues: { windowDays: 30 },
    get_task_economics: { windowDays: 30 },
    get_quality: { range: "30d" },
    get_job_status: { jobId: await id("jobs") },
    get_sdk_event: { identifier: SEARCH_EVENT },
    get_session: { sessionId: SESSION, includeText: true },
    sandbox_get_run: { runId: await id("sandbox_runs") },
    get_scorer: { scorerId: await id("trace_scorers") },
    get_alert: { alertId },
    get_alert_traces: { alertId },
    get_incident: { incidentId: INCIDENT },
    query_monitoring: { query: { version: 1, kind: "step_flow", node: "tool", start: "intent" } },
    evals_get_case: { caseId },
    evals_preview_dataset: { kind: "last_traces", limit: 5 },
    get_dashboard: [{ dashboardId }, { dashboardId, numbers: false }],
    show: [
      { kind: "run", traceId: TRACE },
      { kind: "dashboard", dashboardId },
    ].map((block) => ({
      blocks: [block],
    })),
    get_map_shapes: { map: "world-countries" },
    get_attribute_mapping: { concept: "session" },
    list_sdk_events: ["events", "counts", "rejects", "drops"].map((view) => ({
      range: "24h",
      view,
    })),
  };
  const document = { type: "ratel.dashboard", version: 1, name: "D", widgets: [] };
  const entryId = await id("runtime_catalog_entries", "entry_id", "kind = 'tool'");
  const model = { provider: "openai", model: "gpt-5" };
  writing = [
    ["create_skill", { skill: { name: "b-skill", description: "A skill", body: "Do it" } }],
    ["import_skills", { skills: [{ name: "c-skill", description: "A skill", body: "Do it" }] }],
    ["update_skill", { skillId, patch: { description: "Another" } }],
    ["publish_skill", { skillId }],
    ["archive_skill", { skillId }],
    ["create_prompt", { name: "a-prompt", text: "Be kind" }],
    ["create_model", { name: "b-model", ...model }],
    ["edit_model", { modelId, expectedVersion: 1, description: "Another" }],
    ["publish_model", { modelId }],
    ["archive_model", { modelId }],
    ["set_catalog_override", { kind: "tool", entryId, searchableDescription: "Plans" }],
    ["generate_tool_crafts", {}],
    ["evals_remove_dataset_row", { dataset, rowId: caseId }],
    ["import_dashboard", { document }],
    ["change_dashboard", { action: "create", name: "E" }],
    ["change_alert", { action: "pause", alertId }],
    [
      "change_alert",
      {
        action: "create",
        alert: { name: "Many", query: metric, operator: "above", threshold: 1, windowMinutes: 60 },
      },
    ],
    ["change_agent_card_settings", { showResolvedByOthers: true }],
    ["onboarding_skip_step", { step: "backfill" }],
  ];
}

test("a key with no content access gets no captured text from an open tool", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const problems: string[] = [];
  const open = operations.filter(
    ({ id, contentAccess, mutates }) => contentAccess !== "required" && !mutates && !BY_HAND[id],
  );
  const reads = async (auth: McpAuthContext) =>
    new Map(
      await Promise.all(
        open.map(async ({ id }) => {
          const calls = [reading[id] ?? {}].flat();
          return [id, await Promise.all(calls.map((params) => call(id, params, auth)))] as const;
        }),
      ),
    );

  const control = await reads(full);
  for (const { id, contentAccess } of open) {
    const results = control.get(id) ?? [];
    for (const result of results)
      if (!result.ok) problems.push(`${id}: the control call failed: ${JSON.stringify(result)}`);
    const shows = markersIn(results).length > 0;
    if (contentAccess === "checked" && shows === id in NO_CONTROL)
      problems.push(
        `${id}: ${shows ? "take it out of NO_CONTROL" : "the control shows no marker"}`,
      );
    if (contentAccess === "none" && shows)
      problems.push(`${id}: gives ${markersIn(results)} and is marked none`);
  }
  for (const on of [true, false]) {
    await marked.setContentReading(on);
    // With the setting on, a key without the scope. With it off, a key with every scope.
    for (const [id, result] of await reads(on ? withoutScope() : full))
      if (markersIn(result).length > 0)
        problems.push(`${id}: gives ${markersIn(result)}, content reading ${on}`);
  }
  await marked.setContentReading(true);
  assert.deepEqual(problems, []);
});

test("the stored error text of a failed span is in get_span, only with content access", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const errorText = async (auth: McpAuthContext) => {
    const result = await call("get_span", { traceId: TRACE, spanId: TOOL_SPAN }, auth);
    assert.ok(result.ok);
    return markersIn(result)
      .filter((marker) => /status_message|exception/.test(marker))
      .sort();
  };
  assert.deepEqual(await errorText(full), [
    "zqmark.spans.exception_message",
    "zqmark.spans.exception_stacktrace",
    "zqmark.spans.status_message",
  ]);
  assert.deepEqual(await errorText(withoutScope()), []);
});

test("an open tool that changes something answers with no captured text", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const problems: string[] = [];
  for (const [id, params] of writing) {
    const result = await call(id, params, withoutScope());
    if (!result.ok) problems.push(`${id}: ${JSON.stringify(result)}`);
    if (markersIn(result).length > 0) problems.push(`${id}: gives ${markersIn(result)}`);
  }
  assert.deepEqual(problems, []);
});

test("each open tool is called here, or says why it is not", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const written = new Set(writing.map(([id]) => id));
  const missing = operations.filter(
    ({ id, contentAccess, mutates }) =>
      contentAccess !== "required" && mutates && !written.has(id) && !BY_HAND[id],
  );
  assert.deepEqual(
    missing.map(({ id }) => id),
    [],
  );
  const open = new Set(
    operations.filter(({ contentAccess }) => contentAccess !== "required").map(({ id }) => id),
  );
  const listed = [BY_HAND, NO_CONTROL, reading].flatMap(Object.keys).concat([...written]);
  assert.deepEqual(
    listed.filter((id) => !open.has(id)),
    [],
    "a list names a tool that is not open",
  );
});

test("a tool that requires content access refuses both keys", {
  skip: CLICKHOUSE_SKIP,
}, async () => {
  const required = operations.filter(({ contentAccess }) => contentAccess === "required");
  assert.ok(required.length > 0);
  for (const on of [true, false]) {
    await marked.setContentReading(on);
    for (const { id } of required) {
      const result = await call(id, {}, on ? withoutScope() : full);
      assert.ok(!result.ok, id);
      assert.equal(result.reason, "no_content_access", id);
    }
  }
  await marked.setContentReading(true);
});
