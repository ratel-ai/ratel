import assert from "node:assert/strict";
import { test } from "node:test";
import type { NewBuild, SandboxBuild } from "./build-ports";
import { type RequestBuildDeps, requestBuild } from "./service";

// A simulated build keeps the branch and the pull request title of its change for the label of
// its version.
test("a simulated build keeps the branch and the pull request title of its change", async () => {
  const made: NewBuild[] = [];
  const deps: RequestBuildDeps = {
    builds: {
      create: async (build) => {
        made.push(build);
        return { ...build, id: "build-1" } as SandboxBuild;
      },
      pendingFor: async () => null,
      retarget: async () => false,
      setNotify: async () => false,
    },
    agentKeyOf: async () => null,
    traces: { count: async () => 0 },
    queue: async () => {},
  };
  await requestBuild(
    {
      projectId: "p1",
      codeAgentId: "agent-1",
      commitSha: "b".repeat(40),
      trigger: "pull_request",
      pullRequest: 12,
      branch: "fix/x",
      pullRequestTitle: "Fix X",
    },
    deps,
  );
  assert.deepEqual(
    made.map((build) => [build.pullRequest, build.branch, build.pullRequestTitle]),
    [[12, "fix/x", "Fix X"]],
  );
});
