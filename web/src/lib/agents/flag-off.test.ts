import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import { buildAgentToolset } from "@/lib/agents/tools/toolset";
import { consoleNav, flattenNav } from "@/lib/console/navigation";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { assembleOperations } from "@/lib/mcp/operations";
import { defaultOverviewDeps } from "@/lib/mcp/operations/overview";
import { agentsForCaller } from "@/lib/mcp/operations/project-agent";
import { offeredWidgetsFor } from "@/lib/views/overview-layout/domain/layout";
import { agentsEnabled, agentsOrganizationIds } from "./gate";

/** The `agents` flag off: no Agent tab, no agent operation (ADR-0014). */

const PROJECT = "11111111-1111-4111-8111-111111111111";
/** The thread, card and memory tools: the agent's own toolset never holds them (it has its own memory tools). */
const THREAD_AND_CARD_OPERATIONS = [
  "send_agent_message",
  "ask_agent_in_background",
  "list_agent_threads",
  "get_agent_thread",
  "get_agent_usage",
  "list_agent_cards",
  "get_agent_card",
  "resolve_agent_card",
  "change_agent_card_settings",
  "get_agent_slack_channel",
  "set_agent_slack_channel",
  "list_agent_memory",
  "save_agent_memory",
  "change_agent_memory",
  "delete_agent_memory",
];
/** The routine tools: the agent's own toolset holds them, to read routines and propose one. */
const ROUTINE_OPERATIONS = [
  "list_agent_routines",
  "create_agent_routine",
  "change_agent_routine",
  "enable_agent_routine",
  "disable_agent_routine",
  "run_agent_routine",
  "list_agent_routine_runs",
];
const AGENT_OPERATIONS = [...THREAD_AND_CARD_OPERATIONS, ...ROUTINE_OPERATIONS];
const apiKey: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};

test("the flag is off by default and FF_AGENTS turns it on", async () => {
  const off = await agentsEnabled(
    { projectId: PROJECT },
    { config: resolveConfig(), port: undefined },
  );
  const on = await agentsEnabled(
    { projectId: PROJECT },
    { config: resolveConfig({ env: { FF_AGENTS: "1" } }), port: undefined },
  );
  assert.equal(off, false);
  assert.equal(on, true);
});

test("off, the rail has no Agent item; on, it has one", () => {
  const ids = (agentPage: boolean) =>
    flattenNav(consoleNav({ projectId: PROJECT, additions: [], agentPage })).map((item) => item.id);
  assert.equal(ids(false).includes("agent"), false);
  assert.equal(ids(true).includes("agent"), true);
});

test("off, the agent operations do not exist; on, all three do", () => {
  const off = assembleOperations().map((operation) => operation.id);
  const on = assembleOperations({ agents: true }).map((operation) => operation.id);
  for (const id of AGENT_OPERATIONS) {
    assert.equal(off.includes(id), false, id);
    assert.equal(on.includes(id), true, id);
  }
});

test("a caller with the flag off gets no agent operation, and the project agent never does", async () => {
  assert.equal(await agentsForCaller(apiKey), false);
  assert.equal(
    await agentsForCaller({ kind: "project-agent", projectId: PROJECT, organization: null }),
    false,
  );
});

test("the agent's own toolset never holds the thread and card operations", async () => {
  const toolset = await buildAgentToolset(
    { auth: { kind: "project-agent", projectId: PROJECT, organization: null } },
    { evalsEnabled: async () => false },
  );
  for (const id of THREAD_AND_CARD_OPERATIONS) assert.equal(toolset.registry.has(id), false, id);
  for (const id of ROUTINE_OPERATIONS) assert.equal(toolset.registry.has(id), true, id);
});

test("off, the routines drain step enqueues nothing", async () => {
  const { routinesDueStep } = await import("./routines/due");
  let asked: string[] = [];
  const step = routinesDueStep({
    store: () => ({
      enqueueDue: async (_now, allowed) => {
        asked = await allowed(["org-1"]);
        return [];
      },
    }),
    allowed: (ids) =>
      agentsOrganizationIds(
        ids.map((id) => ({ id })),
        { config: resolveConfig(), port: undefined },
      ),
    now: () => new Date(),
  });
  assert.deepEqual(await step.run(), { agentRoutineRunsEnqueued: 0 });
  assert.deepEqual(asked, []);
});

test("off, the Overview offers no Needs you widget and reads no card; on, it offers it", async () => {
  const ids = (agents: boolean) => offeredWidgetsFor({ agents }).map(({ id }) => id);
  assert.equal(ids(false).includes("needs_you"), false);
  assert.equal(ids(true).includes("needs_you"), true);
  const offered = await defaultOverviewDeps.offeredWidgets(PROJECT, apiKey);
  assert.equal(
    offered.some(({ id }) => id === "needs_you"),
    false,
  );
  assert.equal(await defaultOverviewDeps.needsYou(PROJECT, apiKey), undefined);
});

test("off, the system routines install step and the triggered step enqueue nothing", async () => {
  const { systemRoutinesInstallStep } = await import("./routines/system/install");
  const { routinesTriggeredStep } = await import("./routines/due");
  const allowed = (ids: string[]) =>
    agentsOrganizationIds(
      ids.map((id) => ({ id })),
      { config: resolveConfig(), port: undefined },
    );
  const install = systemRoutinesInstallStep({
    store: () => ({
      installSystem: async (routines, keep) => (await keep(["org-1"])).length * routines.length,
    }),
    allowed,
    now: () => new Date(),
  });
  assert.deepEqual(await install.run(), { agentSystemRoutinesInstalled: 0 });
  const triggered = routinesTriggeredStep({
    store: () => ({
      matchTriggered: async (_now, keep) =>
        (await keep(["org-1"])).map((id) => ({ runId: id, jobId: id, threadId: id })),
    }),
    allowed,
    now: () => new Date(),
  });
  assert.deepEqual(await triggered.run(), { agentRoutineEventRunsEnqueued: 0 });
});
