import assert from "node:assert/strict";
import { test } from "node:test";
import type { RepositoryLink } from "../store";
import { webhookHandlers } from "./index";
import { sourceBuildHandler } from "./source-build";

const SHA = "a".repeat(40);

const push = {
  ref: "refs/heads/main",
  before: "b".repeat(40),
  after: SHA,
  repository: { id: 4242, full_name: "acme/agents" },
  installation: { id: 77 },
  head_commit: { id: SHA, message: "Add a tool", author: { username: "octo" } },
};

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

test("push starts the source builds of each project, and a failure of one does not fail the delivery", async () => {
  const parsed = sourceBuildHandler.parse("push", push);
  assert.ok("handle" in parsed);
  const body = await parsed.handle({
    delivery: "d1",
    links: [link("p-broken"), link("p-ok")],
    deps: {
      recordCommit: async () => ({ id: "c1", created: true }),
      async sourceBuild(l, event) {
        if (l.projectId === "p-broken") throw new Error("GitHub answered 404");
        return {
          started: [{ codeAgentId: "a1", buildId: `b@${event.sha.slice(0, 7)}`, reused: false }],
          skipped: [],
        };
      },
    },
  });
  assert.deepEqual(body.sourceBuilds, [
    { projectId: "p-broken", started: 0, failed: true },
    { projectId: "p-ok", started: 1 },
  ]);
});

test("the source builds start before the before/after, which waits for them", () => {
  const names = webhookHandlers.map((handler) => handler);
  assert.ok(names.indexOf(sourceBuildHandler) >= 0);
  const beforeAfter = webhookHandlers.findIndex(
    (handler) => handler.events.length === 1 && handler.events[0] === "pull_request",
  );
  assert.ok(names.indexOf(sourceBuildHandler) < beforeAfter);
});
