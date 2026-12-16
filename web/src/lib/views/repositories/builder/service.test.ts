import assert from "node:assert/strict";
import { test } from "node:test";
import type { NewBuild, SandboxBuild } from "./build-ports";
import { type RequestBuildDeps, requestBuild } from "./service";

// A simulated build keeps the branch and the pull request title of its change for the label of
// its version, only with the `sandboxVersionSource` switch on.
function deps(source: boolean): RequestBuildDeps & { made: NewBuild[] } {
  const made: NewBuild[] = [];
  return {
    made,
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
    versionSource: async () => source,
  };
}

const INPUT = {
  projectId: "p1",
  codeAgentId: "agent-1",
  commitSha: "b".repeat(40),
  trigger: "pull_request",
  pullRequest: 12,
  branch: "fix/x",
  pullRequestTitle: "Fix X",
};

test("a simulated build keeps the branch and the pull request title with the switch on", async () => {
  const on = deps(true);
  await requestBuild(INPUT, on);
  assert.deepEqual(
    on.made.map((build) => [build.pullRequest, build.branch, build.pullRequestTitle]),
    [[12, "fix/x", "Fix X"]],
  );
});

test("with the switch off a simulated build keeps what main keeps: the pull request number only", async () => {
  const off = deps(false);
  await requestBuild(INPUT, off);
  assert.deepEqual(
    off.made.map((build) => [build.pullRequest, build.branch, build.pullRequestTitle]),
    [[12, null, null]],
  );
});
