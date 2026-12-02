import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import type { PageContext } from "@/lib/agents/page/context";
import { createMemoryUiCommandStore } from "@/lib/agents/page/test-support";
import type { AgentThread } from "@/lib/agents/threads/types";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { defineOperation } from "@/lib/mcp/registry";
import { PAGE_TOOL_IDS, withPageTools } from "./page";
import { type AgentToolCall, buildAgentToolset } from "./toolset";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const auth: McpAuthContext = {
  kind: "project-agent",
  projectId: PROJECT,
  organization: { id: ORG, slug: "acme", effectivePlan: "pro" },
};
const changeDashboard = defineOperation({
  id: "change_dashboard",
  domain: "writes",
  title: "Change a dashboard",
  description: "Change a dashboard's widgets.",
  scope: "project",
  mutates: true,
  params: z.object({ dashboardId: z.string() }),
  async execute() {
    return { data: { changed: true } };
  },
});

const thread = (mode: AgentThread["mode"]): AgentThread => ({
  id: "55555555-5555-4555-8555-555555555555",
  projectId: PROJECT,
  organizationId: ORG,
  agent: "project",
  userId: null,
  title: "t",
  status: "running",
  runJobId: "66666666-6666-4666-8666-666666666666",
  lastError: null,
  traceId: null,
  createdBy: "user_ana",
  privateTo: "user_ana",
  reachOrganizationId: null,
  mode,
  createdAt: new Date(),
  lastMessageAt: new Date(),
});

const page: PageContext = {
  projectId: PROJECT,
  page: {
    id: "dashboards/:id",
    title: "Dashboards: one item",
    path: `/project/${PROJECT}/dashboards/d1`,
  },
  anchors: ["widget:w1"],
  actions: [
    { id: "set_time_range", title: "Time range", description: "Set it.", params: { preset: "7d" } },
    {
      id: "add_widget",
      title: "Add a widget",
      description: "Add a widget to this dashboard.",
      params: { dashboardId: "the dashboard" },
      operationId: "change_dashboard",
    },
  ],
};

async function setup(
  mode: AgentThread["mode"],
  browser?: (store: ReturnType<typeof createMemoryUiCommandStore>) => Promise<void>,
) {
  const store = createMemoryUiCommandStore();
  const approvals: AgentToolCall[] = [];
  const base = await buildAgentToolset(
    { auth },
    {
      operations: () => [changeDashboard],
      evalsEnabled: async () => false,
      repositoriesEnabled: async () => false,
    },
  );
  let clock = 0;
  const toolset = withPageTools(base, {
    thread: thread(mode),
    runJobId: thread(mode).runJobId ?? "",
    store,
    wait: {
      heartbeat: async () => {},
      timeoutMs: 1_000,
      pollMs: 100,
      sleep: async (ms) => {
        clock += ms;
        await browser?.(store);
      },
      now: () => clock,
    },
    latestPage: async () => page,
    awaitApproval: async (call) => {
      approvals.push(call);
      return { ok: true, approved: true, data: { changed: true } };
    },
  });
  const run = (id: string, input: Record<string, unknown>) =>
    toolset.tools[id]?.execute?.(input, { toolCallId: "c1", messages: [], context: {} });
  return { toolset, store, approvals, run };
}

test("the five page tools are offered in an interactive thread only", async () => {
  const interactive = await setup("interactive");
  for (const id of PAGE_TOOL_IDS) {
    assert.ok(interactive.toolset.tools[id], id);
    assert.equal(interactive.toolset.riskOf(id), "read");
  }
  const chat = await setup("chat");
  for (const id of PAGE_TOOL_IDS) assert.equal(chat.toolset.tools[id], undefined, id);
});

test("an undeclared action or a route outside the project is refused and never sent", async () => {
  const { run, store } = await setup("interactive");
  const undeclared = (await run("run_page_action", { actionId: "drop_table", params: {} })) as {
    error: string;
  };
  assert.equal(undeclared.error, "refused");
  const outside = (await run("go_to_page", {
    path: "/project/33333333-3333-4333-8333-333333333333/explore",
  })) as { error: string };
  assert.equal(outside.error, "refused");
  assert.equal(store.rows.length, 0);
});

test("a UI command with no browser fails after the timeout", async () => {
  const { run, store } = await setup("interactive");
  const outcome = (await run("focus_element", { anchor: "widget:w1" })) as {
    error: string;
    message: string;
  };
  assert.equal(outcome.error, "no_browser");
  assert.equal(store.rows[0]?.status, "expired");
});

test("the browser runs a declared action, and its page comes back", async () => {
  const after = { ...page, timeRange: { preset: "7d" } };
  const { run, store } = await setup("interactive", async (commands) => {
    const [pending] = await commands.listPending(thread("interactive").id);
    if (pending) await commands.finish(pending.id, { ok: true, result: { page: after } });
  });
  const outcome = (await run("run_page_action", {
    actionId: "set_time_range",
    params: { preset: "7d" },
  })) as { ok: boolean; page: PageContext };
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.page.timeRange, { preset: "7d" });
  assert.deepEqual(
    { kind: store.rows[0]?.kind, target: store.rows[0]?.target, params: store.rows[0]?.params },
    { kind: "run_page_action", target: "set_time_range", params: { preset: "7d" } },
  );
});

test("a page action that saves data goes to its MCP operation behind the inline approval", async () => {
  const { run, store, approvals } = await setup("interactive");
  const outcome = (await run("run_page_action", {
    actionId: "add_widget",
    params: { dashboardId: "d1" },
  })) as { approved: boolean };
  assert.equal(outcome.approved, true);
  assert.deepEqual(approvals, [{ operationId: "change_dashboard", args: { dashboardId: "d1" } }]);
  assert.equal(store.rows.length, 0, "the browser writes nothing on its own");
});
