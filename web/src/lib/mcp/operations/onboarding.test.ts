import assert from "node:assert/strict";
import { test } from "node:test";
import { CONNECT_COMMAND, ONBOARDING_SETUP_GUIDE } from "@/lib/console/onboarding/flow/guidance";
import { deriveFlow } from "@/lib/console/onboarding/flow/steps";
import { CORE_PLAN, CORE_WORDS } from "@/lib/console/onboarding/plan/core";
import { NO_SETUP, statusFlow, statusOrder } from "@/lib/console/onboarding/plan/setup";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { type DispatchResult, dispatchOperation } from "@/lib/mcp/dispatch";
import { assembleOperations } from "@/lib/mcp/operations";
import { buildRegistry } from "@/lib/mcp/registry";
import { type OnboardingOperationDeps, onboardingOperations } from "./onboarding";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const NEW_PROJECT = "44444444-4444-4444-8444-444444444444";
const ORG = { id: "22222222-2222-4222-8222-222222222222", slug: "acme", effectivePlan: "free" };
const OTHER = { id: "33333333-3333-4333-8333-333333333333", slug: "beta", effectivePlan: "free" };

const oauth = (memberships = [ORG]): McpAuthContext => ({
  kind: "oauth",
  externalUserId: "user_1",
  userId: "u-1",
  memberships: memberships.map((organization) => ({
    organizationId: organization.id,
    role: "admin",
    organization,
  })),
});

const apiKey: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: ORG,
};

function harness(overrides: Partial<OnboardingOperationDeps> = {}) {
  const created: unknown[] = [];
  const skips: unknown[] = [];
  const read: string[] = [];
  const members: unknown[] = [];
  const deps: OnboardingOperationDeps = {
    createProject: async (input) => {
      created.push(input);
      return {
        ok: true,
        id: NEW_PROJECT,
        name: input.name.trim(),
        slug: "support-copilot",
        organizationId: input.organizationId,
      };
    },
    project: async (id) => {
      read.push(id);
      return id === PROJECT || id === NEW_PROJECT
        ? { id, name: "Support Copilot", organizationId: ORG.id }
        : null;
    },
    organizationSlug: async (id) => (id === ORG.id ? ORG.slug : null),
    readFlow: async (_project, member) => {
      members.push(member);
      const flow = deriveFlow(
        {
          name: "done",
          github: "todo",
          slack: "todo",
          traces: "todo",
          scorer: "done",
          sandbox: "running",
        },
        new Set(["slack"]),
      );
      const front = {
        id: "github",
        role: "step" as const,
        state: "todo" as const,
        words: CORE_WORDS.github,
        covers: ["github"],
        edition: false,
      };
      return {
        flow: statusFlow(flow, null, statusOrder(CORE_PLAN)),
        setup: { ...NO_SETUP, front, cards: [front], index: 1, total: 4 },
      };
    },
    skip: async (projectId, step, skipped) => {
      if (step === "name") return { ok: false, error: "The name step cannot be skipped." };
      skips.push([projectId, step, skipped]);
      return { ok: true };
    },
    link: (path) => `https://console.example${path}`,
    ...overrides,
  };
  const call = (id: string, params: Record<string, unknown>, auth: McpAuthContext = oauth()) =>
    dispatchOperation(id, params, {
      registry: buildRegistry(onboardingOperations(deps)),
      auth,
      projectOwner: async (projectId) =>
        projectId === PROJECT || projectId === NEW_PROJECT ? { organizationId: ORG.id } : null,
    });
  return { call, created, skips, read, members };
}

function ok(result: DispatchResult) {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result as Extract<DispatchResult, { ok: true }> & { data: Record<string, unknown> };
}

test("the onboarding tools are always listed", () => {
  const ids = [
    "create_project",
    "onboarding_status",
    "onboarding_setup_guide",
    "onboarding_skip_step",
  ];
  const listed = assembleOperations().map(({ id }) => id);
  for (const id of ids) assert.ok(listed.includes(id), `${id} listed`);
  const ops = new Map(onboardingOperations().map((op) => [op.id, op]));
  assert.equal(ops.get("create_project")?.mutates, true);
  assert.equal(ops.get("onboarding_skip_step")?.mutates, true);
  assert.equal(ops.get("onboarding_status")?.mutates, false);
  assert.equal(ops.get("onboarding_setup_guide")?.mutates, false);
});

test("create_project creates the project in the caller's organization and returns no key", async () => {
  const h = harness();
  const result = ok(await h.call("create_project", { name: "Support Copilot" }));
  assert.deepEqual(h.created, [
    { name: "Support Copilot", organizationId: ORG.id, externalId: "user_1" },
  ]);
  const data = result.data as { project: Record<string, unknown>; summary: string };
  assert.deepEqual(data.project, {
    id: NEW_PROJECT,
    name: "Support Copilot",
    slug: "support-copilot",
    organizationId: ORG.id,
  });
  assert.equal(JSON.stringify(result).includes("apiKey"), false);
  assert.match(result.hint ?? "", /onboarding_status/);
  assert.match(result.hint ?? "", /ratel-ai\/cli connect/);
});

test("create_project: with several organizations the caller names one it belongs to", async () => {
  const h = harness();
  const unnamed = await h.call("create_project", { name: "Agent" }, oauth([ORG, OTHER]));
  assert.equal(unnamed.ok, false);
  assert.match(JSON.stringify(unnamed), /organizationId/);
  const stranger = await h.call(
    "create_project",
    { name: "Agent", organizationId: "55555555-5555-4555-8555-555555555555" },
    oauth([ORG, OTHER]),
  );
  assert.equal(stranger.ok, false);
  ok(
    await h.call(
      "create_project",
      { name: "Agent", organizationId: OTHER.id },
      oauth([ORG, OTHER]),
    ),
  );
  assert.deepEqual(h.created, [{ name: "Agent", organizationId: OTHER.id, externalId: "user_1" }]);
});

test("create_project refuses a project key: it reaches one project, not the organization", async () => {
  const h = harness();
  const result = await h.call("create_project", { name: "Agent" }, apiKey);
  assert.equal(result.ok, false);
  assert.equal((result as { error: string }).error, "forbidden");
  assert.deepEqual(h.created, []);
});

test("create_project passes the console's refusal on, the plan's cap included", async () => {
  const h = harness({
    createProject: async () => ({ ok: false, error: "Your plan allows 1 project." }),
  });
  const result = await h.call("create_project", { name: "Agent" });
  assert.equal(result.ok, false);
  assert.match(JSON.stringify(result), /Your plan allows 1 project\./);
});

test("onboarding_status: each step's state, the next step, and a person's steps as personStep", async () => {
  const h = harness();
  const result = ok(await h.call("onboarding_status", { projectId: PROJECT }));
  const data = result.data as {
    summary: string;
    next: string | null;
    complete: boolean;
    steps: Record<string, unknown>[];
  };
  assert.equal(data.next, "github", "in the order of the plan");
  assert.equal(data.complete, false);
  assert.match(
    data.summary,
    /^Support Copilot: 3 of 6 steps done or skipped\. Next: Link the GitHub repository \(github\)\. Running: sandbox\.$/,
  );
  const byId = new Map(data.steps.map((step) => [step.id, step]));
  assert.deepEqual(
    data.steps.map((step) => [step.id, step.state]),
    [
      ["name", "done"],
      ["github", "todo"],
      ["traces", "todo"],
      ["scorer", "done"],
      ["slack", "skipped"],
      ["sandbox", "running"],
    ],
  );
  const github = byId.get("github") ?? {};
  assert.match(String(github.personStep), /GitHub App/);
  assert.equal(
    github.consoleUrl,
    `https://console.example/project/${PROJECT}/settings/repositories`,
  );
  const traces = byId.get("traces") ?? {};
  assert.equal(traces.personStep, undefined);
  assert.equal(traces.command, CONNECT_COMMAND);
  assert.match(String(traces.action), /ratel-ai\/cli connect/);
  // A done step carries no instructions.
  assert.deepEqual(Object.keys(byId.get("scorer") ?? {}).sort(), ["id", "state", "title"]);
  // A skipped step says how to bring it back.
  assert.match(String(byId.get("slack")?.consoleUrl), /\/org\/acme\/settings\/slack$/);
});

test("onboarding_status says which setup card the person has in front of them", async () => {
  const h = harness();
  const { data } = ok(await h.call("onboarding_status", { projectId: PROJECT }));
  assert.deepEqual(data.card, {
    title: "Connect GitHub",
    text: CORE_WORDS.github.text,
    steps: ["github"],
    index: 2,
    total: 5,
    consoleUrl: `https://console.example/project/${PROJECT}`,
  });
  ok(await h.call("onboarding_status", {}, apiKey));
  assert.deepEqual(h.members, [{ externalId: "user_1", role: "admin" }, null]);
});

test("onboarding_status with a project key reads the key's project", async () => {
  const h = harness();
  ok(await h.call("onboarding_status", {}, apiKey));
  assert.deepEqual(h.read, [PROJECT]);
});

test("onboarding_status without a console origin leaves consoleUrl out", async () => {
  const h = harness({ link: () => null });
  const data = ok(await h.call("onboarding_status", { projectId: PROJECT })).data as {
    steps: Record<string, unknown>[];
  };
  const github = data.steps.find((step) => step.id === "github") ?? {};
  assert.ok(github.personStep);
  assert.equal("consoleUrl" in github, false);
});

test("onboarding_skip_step stores a skip, or takes it back; the name step cannot be skipped", async () => {
  const h = harness();
  const skipped = ok(await h.call("onboarding_skip_step", { projectId: PROJECT, step: "slack" }));
  assert.ok((skipped.data as { flow: unknown }).flow);
  ok(await h.call("onboarding_skip_step", { projectId: PROJECT, step: "slack", skipped: false }));
  assert.deepEqual(h.skips, [
    [PROJECT, "slack", true],
    [PROJECT, "slack", false],
  ]);
  const name = await h.call("onboarding_skip_step", { projectId: PROJECT, step: "name" });
  assert.equal(name.ok, false);
  const unknown = await h.call("onboarding_skip_step", { projectId: PROJECT, step: "nope" });
  assert.equal(unknown.ok, false);
  assert.equal(h.skips.length, 2);
});

test("onboarding_setup_guide returns the guide", async () => {
  const h = harness();
  const data = ok(await h.call("onboarding_setup_guide", {})).data as { guide: string };
  assert.equal(data.guide, ONBOARDING_SETUP_GUIDE);
});
