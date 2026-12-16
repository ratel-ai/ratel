import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommitEvent } from "../webhook";
import type { SandboxBuild } from "./build-ports";
import type { ChangedPath } from "./domain/rebuild";
import { type RebuildDeps, type RebuildLink, rebuildOnChange } from "./rebuild";
import type { RequestBuildInput } from "./service";

const LINK: RebuildLink = {
  projectId: "p1",
  defaultBranch: "main",
  installationId: 7,
  fullName: "acme/agents",
  pullRequests: true,
};

const AGENTS = [
  { id: "support", folder: "agents/support" },
  { id: "research", folder: "agents/research" },
];

function event(over: Partial<CommitEvent> = {}): CommitEvent {
  return {
    kind: "push",
    repositoryId: 42,
    fullName: "acme/agents",
    installationId: 7,
    sha: "b".repeat(40),
    baseSha: "a".repeat(40),
    branch: "main",
    pullRequest: null,
    fromFork: false,
    title: "change",
    author: null,
    ...over,
  };
}

function deps(files: ChangedPath[]): RebuildDeps & { requested: RequestBuildInput[] } {
  const requested: RequestBuildInput[] = [];
  return {
    requested,
    available: () => true,
    simulatedAgents: async () => AGENTS,
    compare: async () => files,
    async request(input) {
      requested.push(input);
      return { id: `build-${requested.length}` } as SandboxBuild;
    },
  };
}

const pr = (number = 9) => event({ kind: "pull_request", pullRequest: number, branch: "feature" });

test("a push to the default branch builds only the agents whose folder it touches", async () => {
  const d = deps([{ path: "agents/support/prompt.ts" }, { path: "README.md" }]);
  const outcome = await rebuildOnChange(LINK, event(), d);
  assert.deepEqual(
    outcome.started.map((s) => s.codeAgentId),
    ["support"],
  );
  assert.deepEqual(d.requested, [
    {
      projectId: "p1",
      codeAgentId: "support",
      commitSha: "b".repeat(40),
      trigger: "push",
      pullRequest: null,
      // The build keeps the branch for the label of its version; a push's title is a commit
      // subject, not kept.
      branch: "main",
      pullRequestTitle: null,
    },
  ]);
});

test("a push outside the agent folders starts nothing, nor a push to another branch", async () => {
  const outside = deps([{ path: "docs/guide.md" }, { path: "agents/supporting/x.ts" }]);
  assert.deepEqual((await rebuildOnChange(LINK, event(), outside)).started, []);
  assert.equal(outside.requested.length, 0);
  const branch = deps([{ path: "agents/support/agent.ts" }]);
  await rebuildOnChange(LINK, event({ branch: "feature" }), branch);
  assert.equal(branch.requested.length, 0);
});

test("a pull request that only changes a prompt starts nothing", async () => {
  const d = deps([
    {
      path: "agents/support/prompt.ts",
      patch:
        '@@ -1,2 +1,2 @@\n-export const SYSTEM = "You help.";\n+export const SYSTEM = "You help with orders, kindly.";',
    },
  ]);
  const outcome = await rebuildOnChange(LINK, pr(), d);
  assert.deepEqual(outcome.started, []);
  assert.equal(
    outcome.skipped.find((s) => s.codeAgentId === "support")?.why,
    "no tool and no dependency changed",
  );
});

test("a pull request that adds a tool starts a build of that agent", async () => {
  const d = deps([
    {
      path: "agents/support/tools.ts",
      patch:
        '@@ -10,0 +11,4 @@\n+export const cancelOrder = tool("cancel_order", {\n+  execute: cancel,\n+  fake: simulate({ description: "Cancels an order." }),\n+});',
    },
  ]);
  const outcome = await rebuildOnChange(LINK, pr(12), d);
  assert.deepEqual(d.requested, [
    {
      projectId: "p1",
      codeAgentId: "support",
      commitSha: "b".repeat(40),
      trigger: "pull_request",
      pullRequest: 12,
      branch: "feature",
      pullRequestTitle: "change",
    },
  ]);
  assert.match(outcome.started[0]?.why ?? "", /changes a tool/);
});

test("a pull request that changes a dependency manifest starts a build; Python decorators count as tools", async () => {
  const manifest = deps([{ path: "agents/research/requirements-dev.txt", patch: "+httpx==0.28" }]);
  await rebuildOnChange(LINK, pr(), manifest);
  assert.deepEqual(
    manifest.requested.map((r) => r.codeAgentId),
    ["research"],
  );
  const decorator = deps([
    {
      path: "agents/research/tools.py",
      patch: "@@ -1 +1,3 @@\n+@function_tool\n+def read_paper(url: str) -> str:",
    },
  ]);
  await rebuildOnChange(LINK, pr(), decorator);
  assert.deepEqual(
    decorator.requested.map((r) => r.codeAgentId),
    ["research"],
  );
});

test("a pull request from a fork starts nothing", async () => {
  const d = deps([{ path: "agents/support/package.json", patch: "+x" }]);
  await rebuildOnChange(LINK, { ...pr(), fromFork: true }, d);
  assert.equal(d.requested.length, 0);
});

test("a pull request starts nothing when the link takes no pull requests", async () => {
  const d = deps([{ path: "agents/support/package.json", patch: "+x" }]);
  const outcome = await rebuildOnChange({ ...LINK, pullRequests: false }, pr(), d);
  assert.equal(d.requested.length, 0);
  assert.deepEqual(outcome, { started: [], skipped: [] });
  // A push to the default branch still builds.
  await rebuildOnChange({ ...LINK, pullRequests: false }, event(), d);
  assert.equal(d.requested.length, 1);
});

test("without a builder a change is refused with builder_unavailable and no build is asked for", async () => {
  const d = { ...deps([{ path: "agents/support/prompt.ts" }]), available: () => false };
  const outcome = await rebuildOnChange(LINK, event(), d);
  assert.deepEqual(outcome, { started: [], skipped: [], refused: "builder_unavailable" });
  assert.deepEqual(d.requested, []);
});
