import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultBranchHandler } from "./default-branch";

function edited(changes: unknown, defaultBranch = "trunk") {
  return {
    action: "edited",
    changes,
    repository: { id: 4242, full_name: "acme/agents", default_branch: defaultBranch },
    installation: { id: 77 },
  };
}

function handlerWith() {
  const calls: Array<{ repositoryId: number; branch: string }> = [];
  const handler = defaultBranchHandler({
    async setDefaultBranch(repositoryId, branch) {
      calls.push({ repositoryId, branch });
      return [{ projectId: "p1", repositoryId }];
    },
  });
  return { handler, calls };
}

test("a default-branch change on GitHub updates every link of that repository", async () => {
  const { handler, calls } = handlerWith();
  const parsed = handler.parse("repository", edited({ default_branch: { from: "main" } }));
  assert.ok("handle" in parsed);
  assert.deepEqual(parsed.repositoryIds, [4242]);
  // Flag-off links follow too: the stored branch stays true for when the flag comes on.
  assert.equal(parsed.always, true);
  const body = await parsed.handle({ delivery: "d1", links: [], deps: noDeps });
  assert.deepEqual(calls, [{ repositoryId: 4242, branch: "trunk" }]);
  assert.deepEqual(body.defaultBranch, {
    repositoryId: 4242,
    branch: "trunk",
    updated: [{ projectId: "p1", repositoryId: 4242 }],
  });
});

test("an edit that leaves the default branch alone is ignored", () => {
  const { handler } = handlerWith();
  assert.deepEqual(handler.parse("repository", edited({ description: { from: "old" } })), {
    ignored: "repository edited without a default-branch change",
  });
});

test("other repository actions and unreadable payloads are ignored", () => {
  const { handler } = handlerWith();
  assert.deepEqual(
    handler.parse("repository", {
      ...edited({ default_branch: { from: "main" } }),
      action: "renamed",
    }),
    { ignored: "repository renamed" },
  );
  assert.deepEqual(handler.parse("repository", { action: "edited" }), {
    ignored: "unreadable payload",
  });
});

test("the handler takes only the repository event", () => {
  assert.deepEqual(handlerWith().handler.events, ["repository"]);
});

const noDeps = { recordCommit: async () => ({ id: "c", created: true }) };
