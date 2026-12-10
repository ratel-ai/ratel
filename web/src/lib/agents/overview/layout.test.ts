import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentThread } from "@/lib/agents/threads/types";
import type { AgentToolset } from "@/lib/agents/tools/toolset";
import {
  KEPT_CHANGES,
  type LayoutRecord,
  NO_RECORD,
} from "@/lib/views/overview-layout/domain/history";
import { WIDGET_CATALOG } from "@/lib/views/overview-layout/domain/layout";
import type { OverviewLayoutStore } from "@/lib/views/overview-layout/ports/store";
import {
  AGENT_LAYOUT_CLIENT,
  CHANGE_LAYOUT_TOOL_ID,
  READ_LAYOUT_TOOL_ID,
  withOverviewLayoutTools,
} from "./layout";

const thread: AgentThread = {
  id: "thread-1",
  projectId: "p1",
  organizationId: "org-1",
  agent: "project",
  userId: null,
  title: "Overview",
  status: "running",
  runJobId: "job-1",
  lastError: null,
  traceId: null,
  createdBy: "user_1",
  privateTo: "user_1",
  reachOrganizationId: null,
  mode: "chat",
  createdAt: new Date(),
  lastMessageAt: new Date(),
};

const base: AgentToolset = {
  catalog: {} as AgentToolset["catalog"],
  tools: {},
  registry: {} as AgentToolset["registry"],
  riskOf: () => undefined,
  dropSecrets: (_id, args) => args,
  redactArgs: (_id, args) => args,
};

function memory() {
  const rows = new Map<string, LayoutRecord>();
  const store: OverviewLayoutStore = {
    async read({ projectId, personId }) {
      return rows.get(`${projectId}/${personId}`) ?? NO_RECORD;
    },
    async update({ projectId, personId }, next) {
      const key = `${projectId}/${personId}`;
      const current = rows.get(key) ?? NO_RECORD;
      const entry = next(current);
      if (!entry) return current;
      const record = {
        layout: entry.layout,
        entries: [{ ...entry, at: new Date() }, ...current.entries].slice(0, KEPT_CHANGES),
      };
      rows.set(key, record);
      return record;
    },
  };
  return { store, rows };
}

function tools(store: OverviewLayoutStore, inThread: AgentThread = thread) {
  const changes = { count: 0 };
  const toolset = withOverviewLayoutTools(base, {
    thread: inThread,
    changes,
    deps: {
      store: () => store,
      offered: async () => WIDGET_CATALOG,
      dashboardWidget: async () => null,
    },
  });
  return { toolset, changes };
}

async function call(toolset: AgentToolset, id: string, input: unknown) {
  const execute = toolset.tools[id]?.execute;
  assert.ok(execute, `tool ${id} exists`);
  return execute(input as never, { toolCallId: "c1", messages: [] } as never);
}

test("the agent changes the member's own Overview at once, as the Project Agent", async () => {
  const { store, rows } = memory();
  const { toolset, changes } = tools(store);
  const result = (await call(toolset, CHANGE_LAYOUT_TOOL_ID, {
    change: "remove",
    widget: "topology",
  })) as { changed: string; undo: string };
  assert.match(result.changed, /topology|Agents/i);
  assert.ok(result.undo, "the member can take it back");
  assert.equal(changes.count, 1);
  const record = rows.get("p1/user_1");
  assert.ok(record, "the member's own layout changed");
  assert.deepEqual(record.entries[0].source, { kind: "mcp", client: AGENT_LAYOUT_CLIENT });
});

test("the agent reads the member's layout and the widgets it may add", async () => {
  const { toolset } = tools(memory().store);
  const read = (await call(toolset, READ_LAYOUT_TOOL_ID, {})) as {
    layout: unknown[];
    revision: string;
    widgets: { id: string }[];
  };
  assert.ok(read.layout.length > 0);
  assert.equal(typeof read.revision, "string");
  assert.deepEqual(
    read.widgets.map(({ id }) => id),
    WIDGET_CATALOG.map(({ id }) => id),
  );
});

test("a change the Overview cannot make is refused and counts nothing", async () => {
  const { toolset, changes } = tools(memory().store);
  const result = (await call(toolset, CHANGE_LAYOUT_TOOL_ID, {
    change: "move",
    widget: "metrics",
  })) as {
    isError: boolean;
    message: string;
  };
  assert.equal(result.isError, true);
  assert.ok(result.message);
  assert.equal(changes.count, 0);
});

test("a run for no one member gets no layout tools; the tools are read class", () => {
  const shared = tools(memory().store, { ...thread, privateTo: null }).toolset;
  assert.equal(shared, base);
  const mine = tools(memory().store).toolset;
  assert.equal(mine.riskOf(CHANGE_LAYOUT_TOOL_ID), "read");
  assert.equal(mine.riskOf(READ_LAYOUT_TOOL_ID), "read");
  assert.equal(mine.riskOf("something_else"), undefined);
});
