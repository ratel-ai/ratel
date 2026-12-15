import assert from "node:assert/strict";
import { test } from "node:test";
import { CONNECT_COMMAND, ONBOARDING_SETUP_GUIDE } from "@/lib/console/onboarding/flow/guidance";
import { deriveFlow } from "@/lib/console/onboarding/flow/steps";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { type DispatchResult, dispatchOperation } from "@/lib/mcp/dispatch";
import { assembleOperations } from "@/lib/mcp/operations";
import { buildRegistry } from "@/lib/mcp/registry";
import {
  type OnboardingOperationDeps,
  onboardingForCaller,
  onboardingOperations,
} from "./onboarding";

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
  const asked: unknown[] = [];
  const deps: OnboardingOperationDeps = {
    enabled: async (subject) => {
      asked.push(subject);
      return true;
    },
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
    project: async (id) =>
      id === PROJECT || id === NEW_PROJECT
        ? { id, name: "Support Copilot", organizationId: ORG.id }
        : null,
    organizationSlug: async (id) => (id === ORG.id ? ORG.slug : null),
    readFlow: async () =>
      deriveFlow(
        {
          name: "done",
          github: "todo",
          slack: "todo",
          traces: "todo",
          scorer: "done",
          sandbox: "running",
        },
        new Set(["slack"]),
      ),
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
  return { call, created, skips, asked };
}

function ok(result: DispatchResult) {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result as Extract<DispatchResult, { ok: true }> & { data: Record<string, unknown> };
}

test("the onboarding tools are listed only with the onboardingFlow switch", () => {
  const ids = [
    "create_project",
    "onboarding_status",
    "onboarding_setup_guide",
    "onboarding_skip_step",
  ];
  const on = assembleOperations({ onboarding: true }).map(({ id }) => id);
  const off = assembleOperations({ onboarding: false }).map(({ id }) => id);
  for (const id of ids) {
    assert.ok(on.includes(id), `${id} listed with the switch on`);
    assert.ok(!off.includes(id), `${id} not listed with it off`);
  }
  const ops = new Map(onboardingOperations().map((op) => [op.id, op]));
  assert.equal(ops.get("create_project")?.mutates, true);
  assert.equal(ops.get("onboarding_skip_step")?.mutates, true);
  assert.equal(ops.get("onboarding_status")?.mutates, false);
  assert.equal(ops.get("onboarding_setup_guide")?.mutates, false);
});

test("onboardingForCaller: a key asks for its project, a person for any organization", async () => {
  const asked: unknown[] = [];
  const enabled = async (subject: unknown) => {
    asked.push(subject);
    return (subject as { organizationId?: string }).organizationId === OTHER.id;
  };
  assert.equal(await onboardingForCaller(oauth([ORG, OTHER]), { enabled }), true);
  assert.equal(await onboardingForCaller(oauth([ORG]), { enabled }), false);
  assert.equal(await onboardingForCaller(apiKey, { enabled }), false);
  assert.deepEqual(asked.at(-1), {
    organizationId: ORG.id,
    projectId: PROJECT,
    actor: `project:${PROJECT}`,
  });
  const failing = async () => {
    throw new Error("flags down");
  };
  assert.equal(await onboardingForCaller(apiKey, { enabled: failing }), false);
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

test("with the switch off for the organization, nothing is created", async () => {
  const h = harness({ enabled: async () => false });
  const result = await h.call("create_project", { name: "Agent" });
  assert.equal(result.ok, false);
  assert.equal((result as { error: string }).error, "forbidden");
  assert.deepEqual(h.created, []);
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
  assert.equal(data.next, "traces", "the agent's own runs come first");
  assert.equal(data.complete, false);
  assert.match(
    data.summary,
    /^Support Copilot: 3 of 6 steps done or skipped\. Next: Connect your agent \(traces\)\. Running: sandbox\.$/,
  );
  const byId = new Map(data.steps.map((step) => [step.id, step]));
  assert.deepEqual(
    data.steps.map((step) => [step.id, step.state]),
    [
      ["name", "done"],
      ["traces", "todo"],
      ["scorer", "done"],
      ["slack", "skipped"],
      ["github", "todo"],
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

test("onboarding_status with a project key reads the key's project", async () => {
  const h = harness();
  ok(await h.call("onboarding_status", {}, apiKey));
  assert.deepEqual(h.asked.at(-1), {
    organizationId: ORG.id,
    projectId: PROJECT,
    actor: `project:${PROJECT}`,
  });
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

test("onboarding_status refuses with the switch off for the project", async () => {
  const h = harness({ enabled: async () => false });
  const result = await h.call("onboarding_status", { projectId: PROJECT });
  assert.equal((result as { error: string }).error, "forbidden");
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
