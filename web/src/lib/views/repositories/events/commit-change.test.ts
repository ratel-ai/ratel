import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeGitHubApp } from "../github/fake";
import type { ProjectRepositoryRow } from "../schema";
import { type CommitChangeDeps, MAX_PATCH_CHARS, readCommitChange } from "./commit-change";
import type { GithubEventView } from "./store";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const BEFORE = "b".repeat(40);
const AFTER = "a".repeat(40);

function push(overrides: Partial<GithubEventView> = {}): GithubEventView {
  return {
    id: "event-1",
    repositoryId: 4242,
    type: "push",
    action: null,
    sha: AFTER,
    branch: "main",
    pullRequest: null,
    actorLogin: "octo",
    environment: null,
    conclusion: null,
    occurredAt: "2026-11-30T10:00:00.000Z",
    codeAgentIds: [],
    summary: {
      repository: "acme/support-agent",
      before: BEFORE,
      headMessage: "Route refunds",
      commits: 2,
    },
    ...overrides,
  };
}

function deps(events: GithubEventView[], linked = true): CommitChangeDeps & { asked: unknown[] } {
  const app = new FakeGitHubApp().addRepository(77, {
    id: 4242,
    fullName: "acme/support-agent",
    defaultBranch: "main",
    private: true,
    commits: {
      [BEFORE]: { "agent.py": "old", "gone.txt": "x" },
      [AFTER]: { "agent.py": "new", "refunds.py": "y".repeat(MAX_PATCH_CHARS * 2) },
    },
  });
  const asked: unknown[] = [];
  return {
    asked,
    app,
    events: async (projectId, filter) => {
      asked.push({ projectId, ...filter });
      return events;
    },
    links: async () =>
      linked
        ? [
            {
              projectId: PROJECT,
              repositoryId: 4242,
              fullName: "acme/support-agent",
              installationId: 77,
              defaultBranch: "main",
            } as ProjectRepositoryRow,
          ]
        : [],
  };
}

test("a pushed commit gives its message, branch and the files changed since the push's before", async () => {
  const d = deps([push()]);
  const change = await readCommitChange(PROJECT, { sha: "aaaaaaa" }, d);
  assert.ok(change && "files" in change);
  assert.equal(change.sha, AFTER);
  assert.equal(change.base, BEFORE);
  assert.equal(change.repository, "acme/support-agent");
  assert.equal(change.branch, "main");
  assert.equal(change.message, "Route refunds");
  assert.equal(change.commits, 2);
  assert.deepEqual(
    change.files?.map((file) => [file.path, file.status]),
    [
      ["agent.py", "modified"],
      ["gone.txt", "removed"],
      ["refunds.py", "added"],
    ],
  );
  const big = change.files?.find((file) => file.path === "refunds.py");
  assert.ok((big?.patch?.length ?? 0) <= MAX_PATCH_CHARS + 20);
  assert.equal(big?.patchTruncated, true);
  assert.deepEqual(d.asked, [
    { projectId: PROJECT, sha: "aaaaaaa", repositoryId: undefined, limit: 20 },
  ]);
});

test("an unknown commit is null; an unlinked repository is null", async () => {
  assert.equal(await readCommitChange(PROJECT, { sha: AFTER }, deps([])), null);
  assert.equal(await readCommitChange(PROJECT, { sha: AFTER }, deps([push()], false)), null);
});

test("a commit seen only in a deployment has no message, and its files come from its parent when GitHub has it", async () => {
  const deployment = push({ type: "deployment", summary: { repository: "acme/support-agent" } });
  const change = await readCommitChange(PROJECT, { sha: AFTER }, deps([deployment]));
  assert.ok(change);
  assert.equal(change.message, null);
  assert.equal(change.base, `${AFTER}^`);
  // The fake App knows no parent ref: the files are unknown, and the answer says so.
  assert.equal(change.files, null);
  assert.match(change.filesUnavailable ?? "", /GitHub/);
});
