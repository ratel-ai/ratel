import assert from "node:assert/strict";
import { test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { McpOperationError } from "@/lib/mcp/errors";
import { assembleOperations } from "@/lib/mcp/operations";
import { getLogger } from "@/lib/platform/logger";
import type { FeedbackItem } from "@/lib/views/agent-feedback/model";
import { type AgentFeedbackOperationDeps, agentFeedbackOperations } from "./agent-feedback";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-20T12:00:00.000Z");
const organization = { id: "org-1", slug: "acme", effectivePlan: "pro" };

const member = { kind: "oauth", userId: "u", memberships: [] } as unknown as McpAuthContext;
const key = (scopes: string[]) =>
  ({
    kind: "api-key",
    projectId: PROJECT,
    apiKeyId: "key-1",
    scopes,
    organization,
  }) as unknown as McpAuthContext;

function item(overrides: Partial<FeedbackItem>): FeedbackItem {
  return {
    traceId: "t1",
    spanId: "s1",
    sessionId: "session-1",
    at: "2026-12-19T10:00:00.000Z",
    agent: "site-copilot",
    server: "docs",
    serverInArguments: false,
    tool: "give_feedback",
    target: { name: "docs__search", toolId: "docs__search" },
    captured: true,
    message: "Secret words",
    category: "tool_error",
    severity: "high",
    extra: [{ name: "note", value: "Secret words" }],
    failed: false,
    ...overrides,
  };
}

const ITEMS = [
  item({}),
  item({ traceId: "t2", server: "wiki", target: { name: "Secret words", toolId: null } }),
];

async function run(
  params: Record<string, unknown>,
  overrides: Partial<AgentFeedbackOperationDeps> = {},
  auth: McpAuthContext = member,
) {
  const windows: { since: Date; until: Date }[] = [];
  const deps: AgentFeedbackOperationDeps = {
    enabled: async () => true,
    getOrganization: async () => organization as never,
    loadAgentFeedback: async (_projectId, window) => {
      windows.push(window);
      return { items: ITEMS, capped: false };
    },
    contentOptIn: async () => false,
    now: () => NOW,
    ...overrides,
  };
  const [operation] = agentFeedbackOperations(deps);
  assert.ok(operation);
  const result = await operation.execute(
    { auth, projectId: PROJECT, organizationId: "org-1", logger: getLogger("test") },
    operation.params.parse({ projectId: PROJECT, ...params }),
  );
  return { result, data: result.data as Record<string, never>, windows };
}

test("a member reads each item with its links, its text and the counts of the window", async () => {
  const { data, result, windows } = await run({ windowDays: 7, limit: 1 });
  assert.deepEqual(windows, [{ since: new Date("2026-12-13T12:00:00.000Z"), until: NOW }]);
  const [first] = data.items as Record<string, unknown>[];
  assert.equal(first?.message, "Secret words");
  assert.equal(first?.traceHref, `/project/${PROJECT}/traces/t1`);
  assert.equal(first?.spanId, "s1");
  assert.equal(first?.sessionId, "session-1");
  assert.equal(data.total, 2);
  assert.equal((data.targets as unknown[]).length, 2);
  assert.equal(result.truncated, true);
  assert.match(String(data.summary), /^2 reports/);
});

test("the filters narrow the items", async () => {
  assert.equal((await run({ tool: "docs__search" })).data.total, 1);
  assert.equal((await run({ server: "wiki" })).data.total, 1);
  assert.equal((await run({ tool: "nothing" })).data.total, 0);
});

test("an API key without content access gets no captured text, and cannot ask for it by filter", async () => {
  for (const [scopes, optIn] of [
    [["mcp:read"], true],
    [["mcp:read", "content:read"], false],
  ] as const) {
    const deps = { contentOptIn: async () => optIn };
    const { result, data } = await run({}, deps, key([...scopes]));
    assert.ok(!JSON.stringify(result).includes("Secret words"));
    assert.equal(data.contentWithheld, true);
    assert.equal((data.items as unknown[]).length, 2);
    assert.equal((await run({ tool: "Secret words" }, deps, key([...scopes]))).data.total, 0);
  }
  const allowed = await run(
    {},
    { contentOptIn: async () => true },
    key(["mcp:read", "content:read"]),
  );
  assert.ok(JSON.stringify(allowed.result).includes("Secret words"));
});

test("with the switch off the tool is not listed, and refuses the project", async () => {
  const listed = (agentFeedback: boolean) =>
    assembleOperations({ agentFeedback }).some(({ id }) => id === "list_agent_feedback");
  assert.equal(listed(false), false);
  assert.equal(listed(true), true);
  await assert.rejects(
    run(
      {},
      {
        enabled: async () => false,
        loadAgentFeedback: async () => assert.fail("the spans are never read"),
      },
    ),
    (error) => error instanceof McpOperationError && error.code === "forbidden",
  );
});
