import assert from "node:assert/strict";
import { test } from "node:test";
import type { RepositoryLink } from "../store";
import { beforeAfterHandler } from "./before-after";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);

function pullRequest(action: string, headRepo: { id: number } | null = { id: 4242 }) {
  return {
    action,
    number: 12,
    repository: { id: 4242, full_name: "acme/agents" },
    installation: { id: 77 },
    pull_request: {
      title: "Refund once",
      user: { login: "octo" },
      head: { sha: HEAD, ref: "fix/refund", repo: headRepo },
      base: { sha: BASE, ref: "main", repo: { id: 4242 } },
    },
  };
}

function link(projectId: string, pullRequests = true): RepositoryLink {
  return {
    projectId,
    organizationId: "org",
    provider: "github",
    repositoryId: 4242,
    fullName: "acme/agents",
    installationId: 77,
    defaultBranch: "main",
    versionBranches: [],
    pullRequests,
    configPath: "ratel.yaml",
    ciApiKeyId: null,
    setupPullRequestUrl: null,
    setupWorkflows: [],
    linkedBy: "user_1",
    linkedAt: new Date(),
  };
}

async function handle(payload: unknown, links: RepositoryLink[]) {
  const queued: unknown[] = [];
  const parsed = beforeAfterHandler.parse("pull_request", payload);
  if ("ignored" in parsed) return { ignored: parsed.ignored, queued };
  await parsed.handle({
    delivery: "d1",
    links,
    deps: {
      recordCommit: async () => ({ id: "c", created: true }),
      queueBeforeAfter: async (input) => {
        queued.push(input);
        return { id: `job-${queued.length}` };
      },
    },
  });
  return { queued };
}

test("each action of a same-repository pull request queues its before/after", async () => {
  for (const action of ["opened", "synchronize", "reopened", "ready_for_review"]) {
    const { queued } = await handle(pullRequest(action), [link("p1")]);
    assert.deepEqual(queued, [
      { projectId: "p1", repositoryId: 4242, pullRequest: 12, headSha: HEAD, baseSha: BASE },
    ]);
  }
});

test("a fork's pull request gets no run", async () => {
  const fork = await handle(pullRequest("opened", { id: 9999 }), [link("p1")]);
  assert.deepEqual(fork, { ignored: "pull requests from forks are ignored", queued: [] });
  const deleted = await handle(pullRequest("opened", null), [link("p1")]);
  assert.deepEqual(deleted.queued, []);
});

test("a closed pull request and a link that takes no pull requests queue nothing", async () => {
  assert.deepEqual((await handle(pullRequest("closed"), [link("p1")])).queued, []);
  assert.deepEqual((await handle(pullRequest("opened"), [link("p1", false)])).queued, []);
});
