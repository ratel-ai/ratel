import assert from "node:assert/strict";
import { test } from "node:test";
import type { RepositoryLink } from "../store";
import { rebuildHandler } from "./rebuild";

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

test("a rebuild that fails for one project (GitHub's comparison fails) does not fail the delivery", async () => {
  const parsed = rebuildHandler.parse("push", push);
  assert.ok("handle" in parsed);
  const seen: string[] = [];
  const body = await parsed.handle({
    delivery: "d1",
    links: [link("p-broken"), link("p-ok")],
    deps: {
      recordCommit: async () => ({ id: "c1", created: true }),
      async rebuild(l) {
        seen.push(l.projectId);
        if (l.projectId === "p-broken") throw new Error("GitHub answered 404");
        return { started: [{ codeAgentId: "a1", buildId: "b1", why: "changed" }], skipped: [] };
      },
    },
  });
  assert.deepEqual(seen, ["p-broken", "p-ok"]);
  assert.deepEqual(body.builds, [
    { projectId: "p-broken", started: 0, skipped: 0, failed: true },
    { projectId: "p-ok", started: 1, skipped: 0 },
  ]);
});

test("a project whose deployment has no builder answers refused builder_unavailable", async () => {
  const parsed = rebuildHandler.parse("push", push);
  assert.ok("handle" in parsed);
  const body = await parsed.handle({
    delivery: "d2",
    links: [link("p-oss")],
    deps: {
      recordCommit: async () => ({ id: "c1", created: true }),
      rebuild: async () => ({ started: [], skipped: [], refused: "builder_unavailable" }),
    },
  });
  assert.deepEqual(body.builds, [
    { projectId: "p-oss", started: 0, skipped: 0, refused: "builder_unavailable" },
  ]);
});
