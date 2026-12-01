import assert from "node:assert/strict";
import { test } from "node:test";
import type { RepositoryLink } from "../store";
import { detectOnPushHandler } from "./detect-on-push";

const SHA = "a".repeat(40);

function push(branch: string) {
  return {
    ref: `refs/heads/${branch}`,
    before: "b".repeat(40),
    after: SHA,
    repository: { id: 4242, full_name: "acme/agents" },
    installation: { id: 77 },
    head_commit: { id: SHA, message: "Change the prompt", author: { username: "octo" } },
  };
}

function link(projectId: string): RepositoryLink {
  return {
    projectId,
    organizationId: "org",
    provider: "github",
    repositoryId: 4242,
    fullName: "acme/agents",
    installationId: 77,
    defaultBranch: "main",
    versionBranches: [],
    pullRequests: true,
    configPath: "ratel.yaml",
    ciApiKeyId: null,
    setupPullRequestUrl: null,
    setupWorkflows: [],
    linkedBy: "user_1",
    linkedAt: new Date(),
  };
}

async function handle(branch: string, links: RepositoryLink[]) {
  const queued: Array<{ projectId: string; repositoryId: number; sha: string }> = [];
  const parsed = detectOnPushHandler.parse("push", push(branch));
  assert.ok("handle" in parsed);
  const body = await parsed.handle({
    delivery: "d1",
    links,
    deps: {
      recordCommit: async () => ({ id: "c", created: true }),
      queueDetection: async (input) => {
        queued.push(input);
        return { id: `job-${queued.length}` };
      },
    },
  });
  return { queued, body };
}

test("a push to the default branch queues a detection at the pushed commit for each project", async () => {
  const { queued, body } = await handle("main", [link("p1"), link("p2")]);
  assert.deepEqual(queued, [
    { projectId: "p1", repositoryId: 4242, sha: SHA },
    { projectId: "p2", repositoryId: 4242, sha: SHA },
  ]);
  assert.deepEqual(body.detections, [
    { projectId: "p1", jobId: "job-1" },
    { projectId: "p2", jobId: "job-2" },
  ]);
});

test("a push to another branch queues nothing", async () => {
  const { queued } = await handle("feature/x", [link("p1")]);
  assert.deepEqual(queued, []);
});

test("a pull request is not a push", () => {
  assert.deepEqual(detectOnPushHandler.events, ["push"]);
});
