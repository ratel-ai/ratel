import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeGitHubApp } from "../github/fake";
import { runBeforeAfter } from "./check";
import { commentMarkerOf } from "./comment";
import { diffOf, fakeDeps } from "./fakes";
import { postComment } from "./post";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);

test("two projects that link one repository write a comment each", async () => {
  const app = new FakeGitHubApp().addRepository(77, {
    id: 4242,
    fullName: "acme/agents",
    defaultBranch: "main",
    private: true,
    commits: {},
  });
  const deps = fakeDeps({
    commits: new Map([
      [
        HEAD,
        { sandboxVersionId: null, diff: diffOf("tools/refund_order.py"), diffTruncated: false },
      ],
    ]),
    versions: new Map(),
    evals: [{ id: "e1", name: "Refunds", tools: ["refund_order"], rows: [] }],
  });
  const payload = { repositoryId: 4242, pullRequest: 12, headSha: HEAD, baseSha: BASE };
  for (const project of ["p1", "p2"]) {
    const result = await runBeforeAfter(project, payload, deps);
    assert.ok("checkId" in result);
    const posted = await postComment(result.checkId, {
      app,
      link: deps.link,
      checks: deps.checks,
      compare: async () => null,
      links: { origin: "https://app.ratel.sh" },
    });
    assert.ok(posted.posted);
  }
  const comments = app.comments.get("acme/agents") ?? [];
  assert.equal(comments.length, 2);
  assert.ok(comments[0].body.startsWith(`<!-- ratel:${commentMarkerOf("p1")} -->`));
  assert.ok(comments[1].body.startsWith(`<!-- ratel:${commentMarkerOf("p2")} -->`));
});
