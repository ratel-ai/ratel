import assert from "node:assert/strict";
import { test } from "node:test";
import { type AgentUsageDeps, readAgentUsage, type UsageView } from "./actions";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-11-29T12:00:00Z");

function deps(view: UsageView, overrides: Partial<AgentUsageDeps> = {}) {
  const since: Date[] = [];
  const value: AgentUsageDeps = {
    getSession: async () => ({ user: { id: "u1", externalId: "user_1" } }),
    findProjectScope: async (projectId) =>
      projectId === PROJECT ? { project: { id: PROJECT }, organization: { id: ORG } } : null,
    enabled: async () => true,
    isRestricted: async () => false,
    usageView: async () => view,
    usageByAgent: async (_org, from) => {
      since.push(from);
      return [
        {
          agent: "project",
          projectId: PROJECT,
          projectName: "Site Copilot",
          calls: 4,
          inputTokens: 1000,
          outputTokens: 100,
          cachedTokens: 0,
          costUsd: 0.02,
        },
        {
          agent: "project",
          projectId: "p2",
          projectName: "Other",
          calls: 1,
          inputTokens: 500,
          outputTokens: 50,
          cachedTokens: 10,
          costUsd: 0.01,
        },
      ];
    },
    checkBudget: async () => ({ allowed: true }),
    now: () => NOW,
    ...overrides,
  };
  return { value, since };
}

test("an admin sees tokens and cost per agent, with totals, over the window", async () => {
  const { value, since } = deps("organization");
  const result = await readAgentUsage({ projectId: PROJECT, windowDays: 30 }, value);
  assert.ok(result.ok);
  assert.equal(result.windowDays, 30);
  assert.equal(result.usage?.agents.length, 2);
  assert.deepEqual(result.usage?.totals, {
    calls: 5,
    inputTokens: 1500,
    outputTokens: 150,
    cachedTokens: 10,
    costUsd: 0.03,
  });
  assert.equal(since[0]?.toISOString(), "2026-10-30T12:00:00.000Z");
});

test("a project's own credential sees its project's agents only: never another project's", async () => {
  const { value } = deps("project");
  const result = await readAgentUsage({ projectId: PROJECT }, value);
  assert.ok(result.ok);
  assert.deepEqual(
    result.usage?.agents.map((row) => row.projectId),
    [PROJECT],
  );
  assert.deepEqual(result.usage?.totals, {
    calls: 4,
    inputTokens: 1000,
    outputTokens: 100,
    cachedTokens: 0,
    costUsd: 0.02,
  });
});

test("a member sees the limit state only", async () => {
  const { value } = deps("none", {
    checkBudget: async () => ({
      allowed: false,
      cap: "organization",
      resetsAt: null,
      message: "Used up.",
    }),
  });
  const result = await readAgentUsage({ projectId: PROJECT }, value);
  assert.ok(result.ok);
  assert.equal(result.usage, null);
  assert.equal(result.windowDays, 7);
  assert.deepEqual(result.limit, {
    allowed: false,
    cap: "organization",
    resetsAt: null,
    message: "Used up.",
  });
});

test("with the flag off the usage is refused", async () => {
  const { value } = deps("organization", { enabled: async () => false });
  assert.equal((await readAgentUsage({ projectId: PROJECT }, value)).ok, false);
});
