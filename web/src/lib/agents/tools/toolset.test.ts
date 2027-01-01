import assert from "node:assert/strict";
import { test } from "node:test";
import { INVOKE_TOOL_ID, SEARCH_CAPABILITIES_ID } from "@ratel-ai/sdk";
import { z } from "zod";
import type { McpAuthContext } from "@/lib/mcp/auth";
import type { DispatchResult } from "@/lib/mcp/dispatch";
import { assembleOperations } from "@/lib/mcp/operations";
import { defineOperation, type McpOperation } from "@/lib/mcp/registry";
import { riskClass } from "./risk";
import { type AgentToolsetDeps, buildAgentToolset } from "./toolset";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const auth: McpAuthContext = {
  kind: "project-agent",
  projectId: PROJECT,
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};

const listFailures = defineOperation({
  id: "list_failed_traces",
  domain: "observability",
  title: "Failed traces",
  description: "List the traces that failed with an error in a time window.",
  keywords: ["errors", "failures"],
  scope: "project",
  mutates: false,
  contentAccess: "none",
  params: z.object({ since: z.string().optional() }),
  async execute() {
    return { data: [] };
  },
});

const createAlert = defineOperation({
  id: "create_alert_rule",
  domain: "writes",
  title: "Create alert",
  description: "Create an alert rule that posts to a webhook.",
  scope: "project",
  mutates: true,
  contentAccess: "none",
  secretParams: ["webhookUrl"],
  params: z.object({ name: z.string(), webhookUrl: z.string() }),
  async execute() {
    return { data: { id: "a1" } };
  },
});

const orgWide = defineOperation({
  id: "list_org_members",
  domain: "account",
  title: "Members",
  description: "List the members of the organization.",
  scope: "organization",
  mutates: false,
  contentAccess: "none",
  params: z.object({}),
  async execute() {
    return { data: [] };
  },
});

const appOnly: McpOperation = { ...listFailures, id: "view_only_step", appOnly: true };
// A person's own thing, such as their Overview layout: the project's agent is refused it.
const personOnly: McpOperation = { ...createAlert, id: "change_my_layout", personOnly: true };

type Dispatched = { operationId: string; args: Record<string, unknown> };

function fakeDeps(dispatched: Dispatched[] = []): Partial<AgentToolsetDeps> {
  return {
    operations: () => [listFailures, createAlert, orgWide, appOnly, personOnly],
    evalsEnabled: async () => false,
    dispatch: async (operationId, args): Promise<DispatchResult> => {
      dispatched.push({ operationId, args });
      return { ok: true, operation_id: operationId, data: { rows: [] } };
    },
  };
}

async function invoke(
  toolset: Awaited<ReturnType<typeof buildAgentToolset>>,
  toolId: string,
  args: Record<string, unknown>,
) {
  const invokeTool = toolset.tools[INVOKE_TOOL_ID];
  assert.ok(invokeTool?.execute);
  return invokeTool.execute({ toolId, args }, { toolCallId: "c1", messages: [], context: {} });
}

async function searchHits(toolset: Awaited<ReturnType<typeof buildAgentToolset>>, query: string) {
  const search = toolset.tools[SEARCH_CAPABILITIES_ID];
  assert.ok(search?.execute);
  const result = (await search.execute(
    { query },
    { toolCallId: "c0", messages: [], context: {} },
  )) as { tools: { groups: Array<{ hits: Array<{ toolId: string; guide?: string }> }> } };
  return result.tools.groups.flatMap((group) => group.hits);
}

test("the toolset holds only what the identity may use: no app-only, organization-wide or person-only tool", async () => {
  const toolset = await buildAgentToolset({ auth }, fakeDeps());
  assert.deepEqual([...toolset.registry.keys()].sort(), [
    "create_alert_rule",
    "list_failed_traces",
  ]);
  assert.deepEqual(
    Object.keys(toolset.tools).sort(),
    [INVOKE_TOOL_ID, SEARCH_CAPABILITIES_ID].sort(),
  );
});

test("a flag-off operation is absent: with `evals` off, no sandbox or eval tool is in the toolset", async () => {
  const deps = { evalsEnabled: async () => false };
  const off = await buildAgentToolset({ auth }, deps);
  const on = await buildAgentToolset({ auth }, { evalsEnabled: async () => true });
  const evalTools = assembleOperations({ evals: true })
    .map(({ id }) => id)
    .filter((id) => !assembleOperations({ evals: false }).some((op) => op.id === id));
  assert.ok(evalTools.length > 0);
  for (const id of evalTools) {
    assert.equal(off.registry.has(id), false, id);
    assert.equal(off.catalog.getExecutable(id), undefined, id);
  }
  assert.ok(evalTools.some((id) => on.registry.has(id)));
});

test("the agent's own toolset holds the routine tools, never the thread, card, memory, onboarding and draft tools", async () => {
  const toolset = await buildAgentToolset({ auth }, { evalsEnabled: async () => false });
  const listed = assembleOperations().map(({ id }) => id);
  for (const id of [
    "send_agent_message",
    "list_agent_cards",
    "save_agent_memory",
    "onboarding_setup_guide",
    "onboarding_status",
    "onboarding_skip_step",
    "create_project",
    "draft_alert",
    "draft_scorer",
  ]) {
    assert.ok(listed.includes(id), id);
    assert.equal(toolset.registry.has(id), false, id);
  }
  for (const id of ["list_agent_routines", "create_agent_routine"]) {
    assert.equal(toolset.registry.has(id), true, id);
  }
});

test("each tool's risk class comes from mutates", async () => {
  assert.equal(riskClass(listFailures), "read");
  assert.equal(riskClass(createAlert), "act");
  const toolset = await buildAgentToolset({ auth }, fakeDeps());
  assert.equal(toolset.riskOf("list_failed_traces"), "read");
  assert.equal(toolset.riskOf("create_alert_rule"), "act");
});

test("a read call dispatches", async () => {
  const dispatched: Dispatched[] = [];
  const toolset = await buildAgentToolset({ auth }, fakeDeps(dispatched));
  const result = await invoke(toolset, "list_failed_traces", { since: "today" });
  assert.deepEqual(dispatched, [{ operationId: "list_failed_traces", args: { since: "today" } }]);
  assert.deepEqual(result, { ok: true, operation_id: "list_failed_traces", data: { rows: [] } });
});

test("an act call without consent returns a structured refusal and does not dispatch", async () => {
  const dispatched: Dispatched[] = [];
  const toolset = await buildAgentToolset({ auth }, fakeDeps(dispatched));
  const result = await invoke(toolset, "create_alert_rule", { name: "errors" });
  assert.deepEqual(dispatched, []);
  assert.equal((result as { error: string }).error, "needs_proposal");
  assert.equal((result as { isError: boolean }).isError, true);
  assert.equal((result as { risk: string }).risk, "act");
});

test("an act call with consent dispatches", async () => {
  const dispatched: Dispatched[] = [];
  const toolset = await buildAgentToolset(
    {
      auth,
      consentFor: ({ operationId }) =>
        operationId === "create_alert_rule"
          ? { kind: "command", messageId: "m1", authorId: "u1" }
          : undefined,
    },
    fakeDeps(dispatched),
  );
  await invoke(toolset, "create_alert_rule", { name: "errors" });
  assert.deepEqual(dispatched, [{ operationId: "create_alert_rule", args: { name: "errors" } }]);
});

test("secret params never reach the model: absent from the schema, dropped from the call, redacted when stored", async () => {
  const dispatched: Dispatched[] = [];
  const toolset = await buildAgentToolset(
    { auth, consentFor: () => ({ kind: "command", messageId: "m1", authorId: "u1" }) },
    fakeDeps(dispatched),
  );
  const schema = toolset.catalog.getExecutable("create_alert_rule")?.inputSchema;
  assert.ok(schema);
  assert.equal(JSON.stringify(schema).includes("webhookUrl"), false);
  await invoke(toolset, "create_alert_rule", { name: "e", webhookUrl: "https://hooks/x" });
  assert.deepEqual(dispatched[0]?.args, { name: "e" });
  assert.deepEqual(
    toolset.redactArgs("create_alert_rule", { name: "e", webhookUrl: "https://x" }),
    {
      name: "e",
      webhookUrl: "[secret]",
    },
  );
});

test("the toolset is a Ratel SDK catalog: a search query finds the named operation", async () => {
  const toolset = await buildAgentToolset({ auth }, fakeDeps());
  const search = toolset.tools[SEARCH_CAPABILITIES_ID];
  assert.ok(search?.execute);
  const result = (await search.execute(
    { query: "which traces failed with errors" },
    { toolCallId: "c0", messages: [], context: {} },
  )) as { tools: { groups: Array<{ hits: Array<{ toolId: string }> }> } };
  const ids = result.tools.groups.flatMap((group) => group.hits.map((hit) => hit.toolId));
  assert.equal(ids[0], "list_failed_traces");
});

test("the first search that finds an operation with a guide gives the guide, and later ones do not", async () => {
  const guide = { id: "columns", text: () => "The columns are a and b." };
  const guided: McpOperation = { ...listFailures, guide };
  const deps = { ...fakeDeps(), operations: () => [guided, createAlert] };
  const guidesOf = async (toolset: Awaited<ReturnType<typeof buildAgentToolset>>, query: string) =>
    (await searchHits(toolset, query)).flatMap((hit) =>
      hit.guide ? [[hit.toolId, hit.guide]] : [],
    );

  const toolset = await buildAgentToolset({ auth }, deps);
  assert.deepEqual(await guidesOf(toolset, "webhook alert rule"), []);
  assert.deepEqual(await guidesOf(toolset, "failed traces"), [
    ["list_failed_traces", "The columns are a and b."],
  ]);
  assert.deepEqual(await guidesOf(toolset, "failed traces"), []);
  // Each run has its own toolset, and starts with no guide.
  assert.equal(
    (await guidesOf(await buildAgentToolset({ auth }, deps), "failed traces")).length,
    1,
  );
});

test("two operations with the same guide give it one time in a run, in one search or in two", async () => {
  let texts = 0;
  // The text differs each time, as the RQL guide does: it has the time now.
  const guide = { id: "columns", text: () => `The columns are a and b. ${++texts}` };
  const other = { ...createAlert, guide };
  const deps = { ...fakeDeps(), operations: () => [{ ...listFailures, guide }, other] };
  const guidesOf = async (toolset: Awaited<ReturnType<typeof buildAgentToolset>>, query: string) =>
    (await searchHits(toolset, query)).flatMap((hit) => (hit.guide ? [hit.toolId] : []));

  const together = await buildAgentToolset({ auth }, deps);
  assert.equal((await searchHits(together, "failed traces alert webhook")).length, 2);
  assert.equal(texts, 1);
  const apart = await buildAgentToolset({ auth }, deps);
  assert.deepEqual(await guidesOf(apart, "failed traces"), ["list_failed_traces"]);
  assert.deepEqual(await guidesOf(apart, "webhook"), []);
});

test("over the real operations, the agent has the RQL guide when it finds query_monitoring", async () => {
  const toolset = await buildAgentToolset({ auth }, { evalsEnabled: async () => false });
  const guided = async (query: string) =>
    (await searchHits(toolset, query)).filter((hit) => hit.guide);
  const [hit, ...others] = await guided("output tokens per hour time series metrics");
  assert.equal(hit?.toolId, "query_monitoring");
  assert.match(hit?.guide ?? "", /^- events\(trace_id, /m);
  assert.deepEqual(others, []);
  // run_rql has the same guide, and the run has it now.
  assert.deepEqual(await guided("run an RQL query over traces"), []);
});

test("over the real operations, the agent has the RQL guide when it finds run_rql", async () => {
  const toolset = await buildAgentToolset({ auth }, { evalsEnabled: async () => false });
  const hits = await searchHits(toolset, "run an RQL query over traces");
  const guide = hits.find((hit) => hit.toolId === "run_rql")?.guide ?? "";
  assert.match(guide, /^- events\(trace_id, /m);
  assert.match(guide, /The time now is \d{4}-/);
  assert.deepEqual(
    hits.filter((hit) => hit.guide).map((hit) => hit.toolId),
    ["run_rql"],
  );
});

test("over the real operations, a search for failed traces finds a trace read operation", async () => {
  const toolset = await buildAgentToolset({ auth }, { evalsEnabled: async () => false });
  const hits = toolset.catalog.search("list traces that failed with errors", 5);
  assert.ok(
    hits.some((hit) => hit.toolId === "list_traces"),
    hits.map((hit) => hit.toolId).join(","),
  );
  assert.equal(toolset.riskOf("list_traces"), "read");
});

const REPOSITORY_READS = [
  "repository_list",
  "code_agent_list",
  "pull_request_check_list",
  "github_event_list",
  "github_commit_get",
  "sandbox_build_list",
  "repository_setup_status",
];

// The sandbox build tools (`sandbox_build_*`) come with `evals`, so these tests turn it on.
test("the toolset holds the repository reads, and the repository changes are act", async () => {
  const toolset = await buildAgentToolset({ auth }, { evalsEnabled: async () => true });
  for (const id of REPOSITORY_READS) assert.equal(toolset.riskOf(id), "read", id);
  assert.equal(toolset.riskOf("repository_link"), "act");
  assert.equal(toolset.riskOf("sandbox_build_start"), "act");
});

test("a mutating repository tool without consent is refused and does not dispatch", async () => {
  const dispatched: Dispatched[] = [];
  const toolset = await buildAgentToolset(
    { auth },
    {
      evalsEnabled: async () => true,
      dispatch: async (operationId, args) => {
        dispatched.push({ operationId, args });
        return { ok: true, operation_id: operationId, data: {} };
      },
    },
  );
  for (const [id, args] of [
    ["repository_link", { repositoryId: 4242 }],
    ["repository_open_setup_pr", { repositoryId: 4242 }],
    ["sandbox_build_start", { codeAgentId: "99999999-9999-4999-8999-999999999999" }],
  ] as const) {
    const result = await invoke(toolset, id, { ...args });
    assert.equal((result as { error: string }).error, "needs_proposal", id);
  }
  assert.deepEqual(dispatched, []);
  await invoke(toolset, "github_event_list", { types: ["push"] });
  assert.deepEqual(
    dispatched.map((call: Dispatched) => call.operationId),
    ["github_event_list"],
  );
});

test("the operations a person must call are not the project's agent's, over the real operations", () => {
  const personOnly = assembleOperations({
    evals: true,
    projectAgentToolset: true,
  })
    .filter((operation) => operation.personOnly)
    .map((operation) => operation.id)
    .sort();
  assert.deepEqual(personOnly, [
    "change_overview_layout",
    "list_overview_changes",
    "restore_overview_layout",
    "undo_overview_change",
  ]);
});
