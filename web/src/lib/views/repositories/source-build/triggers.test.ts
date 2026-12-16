import assert from "node:assert/strict";
import { test } from "node:test";
import type { RebuildLink } from "../builder/rebuild";
import type { CommitEvent } from "../webhook";
import type { StartSourceBuildInput } from "./build";
import { type SourceTriggerDeps, sourceBuildOnChange } from "./triggers";

const LINK: RebuildLink = {
  projectId: "p1",
  defaultBranch: "main",
  installationId: 7,
  fullName: "acme/agents",
  pullRequests: true,
};
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);

const push = (over: Partial<CommitEvent> = {}) =>
  ({
    kind: "push",
    repositoryId: 4242,
    sha: HEAD,
    baseSha: BASE,
    branch: "main",
    pullRequest: null,
    fromFork: false,
    ...over,
  }) as CommitEvent;

function harness(changed: string[]) {
  const started: StartSourceBuildInput[] = [];
  const builds = new Map<string, string>();
  const deps: SourceTriggerDeps = {
    agents: async () => [
      { id: "support", folder: "agents/support" },
      { id: "triage", folder: "agents/triage" },
    ],
    compare: async () => changed.map((path) => ({ path })),
    start: async (input) => {
      const key = `${input.codeAgentId}@${input.commitSha}`;
      const existing = builds.get(key);
      if (existing) return { build: { id: existing }, reused: true };
      started.push(input);
      builds.set(key, `build-${started.length}`);
      return { build: { id: `build-${started.length}` }, reused: false };
    },
  };
  return { started, deps };
}

test("a push to the default branch builds only the agent whose folder it touches", async () => {
  const { started, deps } = harness(["agents/support/server.js", "README.md"]);
  const outcome = await sourceBuildOnChange(LINK, push({ title: "Bump deps" }), deps);
  // A push has no pull request: its title is a commit message, not kept.
  assert.deepEqual(
    started.map((input) => [
      input.codeAgentId,
      input.commitSha,
      input.trigger,
      input.branch,
      input.pullRequestTitle,
    ]),
    [["support", HEAD, "push", "main", null]],
  );
  assert.deepEqual(
    outcome.skipped.map((one) => one.codeAgentId),
    ["triage"],
  );
});

test("a push that touches no agent folder, or to another branch, builds nothing", async () => {
  const none = harness(["README.md"]);
  await sourceBuildOnChange(LINK, push(), none.deps);
  assert.equal(none.started.length, 0);
  const other = harness(["agents/support/server.js"]);
  await sourceBuildOnChange(LINK, push({ branch: "feature" }), other.deps);
  assert.equal(other.started.length, 0);
});

test("a same-repository pull request builds its head commit; a fork pull request builds nothing", async () => {
  const same = harness(["agents/support/tools.ts"]);
  await sourceBuildOnChange(
    LINK,
    push({ kind: "pull_request", pullRequest: 12, branch: "fix", title: "Fix refunds" }),
    same.deps,
  );
  // The build keeps the branch and the title of the pull request: its version shows them.
  assert.deepEqual(
    same.started.map((input) => [
      input.codeAgentId,
      input.pullRequest,
      input.branch,
      input.pullRequestTitle,
    ]),
    [["support", 12, "fix", "Fix refunds"]],
  );
  const fork = harness(["agents/support/tools.ts"]);
  await sourceBuildOnChange(
    LINK,
    push({ kind: "pull_request", pullRequest: 13, branch: "fix", fromFork: true }),
    fork.deps,
  );
  assert.equal(fork.started.length, 0);
});

test("the same commit twice reuses the build", async () => {
  const { started, deps } = harness(["agents/support/server.js"]);
  await sourceBuildOnChange(LINK, push(), deps);
  const again = await sourceBuildOnChange(LINK, push(), deps);
  assert.equal(started.length, 1);
  assert.deepEqual(again.started, [{ codeAgentId: "support", buildId: "build-1", reused: true }]);
});
