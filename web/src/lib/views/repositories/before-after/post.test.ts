import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeGitHubApp } from "../github/fake";
import type { EvalTarget } from "../selection/select";
import type { AgentFacts } from "./agents";
import { runBeforeAfter } from "./check";
import { commentMarkerOf } from "./comment";
import { diffOf, fakeDeps } from "./fakes";
import { postComment } from "./post";

const HEAD = "a".repeat(40);
const NEXT = "c".repeat(40);
const BASE = "b".repeat(40);

const SUPPORT: AgentFacts = {
  name: "Support agent",
  folder: "",
  model: "claude-sonnet-4",
  prompts: [],
  tools: ["refund_order"],
};
const REFUNDS: EvalTarget = { id: "e1", name: "Refunds", tools: ["refund_order"], rows: [] };

function githubApp() {
  return new FakeGitHubApp().addRepository(77, {
    id: 4242,
    fullName: "acme/agents",
    defaultBranch: "main",
    private: true,
    commits: {},
  });
}

/** One pull request whose head commits change the given files; each run posts its comment. */
function pullRequest(options: {
  diffs: Record<string, string>;
  agents?: AgentFacts[];
  evals?: EvalTarget[];
}) {
  const app = githubApp();
  const deps = fakeDeps({
    commits: new Map(
      Object.entries(options.diffs).map(([sha, diff]) => [
        sha,
        { sandboxVersionId: null, diff, diffTruncated: false },
      ]),
    ),
    versions: new Map(),
    evals: options.evals ?? [REFUNDS],
    agents: options.agents ?? [SUPPORT],
  });
  const post = (checkId: string) =>
    postComment(checkId, {
      app,
      link: deps.link,
      checks: deps.checks,
      compare: async () => null,
      links: { origin: "https://app.ratel.sh" },
    });
  deps.post = post;
  return {
    app,
    comments: () => app.comments.get("acme/agents") ?? [],
    push: (headSha: string) =>
      runBeforeAfter("p1", { repositoryId: 4242, pullRequest: 12, headSha, baseSha: BASE }, deps),
  };
}

test("a docs-only pull request gets no comment", async () => {
  const pr = pullRequest({ diffs: { [HEAD]: diffOf("README.md", "docs/setup.md") } });
  await pr.push(HEAD);
  assert.deepEqual(pr.comments(), []);
});

test("a pull request that changes a file outside every agent's folder gets no comment", async () => {
  const pr = pullRequest({
    diffs: { [HEAD]: diffOf("scripts/deploy.py") },
    agents: [{ ...SUPPORT, folder: "agents/support" }],
  });
  await pr.push(HEAD);
  assert.deepEqual(pr.comments(), []);
});

test("a pull request that changes an agent's folder gets a comment that names the agent", async () => {
  const pr = pullRequest({
    diffs: { [HEAD]: diffOf("agents/support/agent.py") },
    agents: [
      { ...SUPPORT, folder: "agents/support" },
      { ...SUPPORT, name: "Billing agent", folder: "agents/billing", tools: [] },
    ],
  });
  await pr.push(HEAD);
  const [comment] = pr.comments();
  assert.ok(comment, "a comment is written");
  assert.match(comment.body, /\*\*Support agent\*\* in `agents\/support`/);
  assert.match(comment.body, /code changed in `agents\/support\/agent.py`/);
  assert.doesNotMatch(comment.body, /Billing agent/);
  assert.match(comment.body, /after this pull request merges and deploys, Ratel tags the traces/);
  assert.match(comment.body, /\(errors, cost, quality\) in \[Agent health\]/);
});

test("a prompt or a tool change is named in the comment", async () => {
  const pr = pullRequest({
    diffs: { [HEAD]: diffOf("prompts/system.md", "tools/refund_order.py") },
  });
  await pr.push(HEAD);
  const [comment] = pr.comments();
  assert.ok(comment, "a comment is written");
  assert.match(comment.body, /prompt `prompts\/system.md` changed/);
  assert.match(comment.body, /tool `refund_order` changed/);
});

test("an agent change with evals shows the before/after section", async () => {
  const pr = pullRequest({ diffs: { [HEAD]: diffOf("tools/refund_order.py") } });
  await pr.push(HEAD);
  const [comment] = pr.comments();
  assert.match(comment.body, /#### Evals before\/after/);
  assert.match(comment.body, /\| Refunds \| uses refund\\_order \|/);
});

test("an agent change with no evals shows no evals section", async () => {
  const pr = pullRequest({ diffs: { [HEAD]: diffOf("tools/refund_order.py") }, evals: [] });
  await pr.push(HEAD);
  const [comment] = pr.comments();
  assert.ok(comment, "a comment is written");
  assert.match(comment.body, /tool `refund_order` changed/);
  assert.doesNotMatch(comment.body, /[Ee]val/);
});

test("a pull request that commented, then turns docs-only, keeps its old comment and gets no new one", async () => {
  const pr = pullRequest({
    diffs: { [HEAD]: diffOf("tools/refund_order.py"), [NEXT]: diffOf("README.md") },
  });
  await pr.push(HEAD);
  const [first] = pr.comments();
  assert.ok(first, "the agent change commented");
  const before = first.body;
  await pr.push(NEXT);
  assert.equal(pr.comments().length, 1);
  assert.equal(pr.comments()[0].body, before);
  assert.doesNotMatch(pr.comments()[0].body, /ccccccc/);
});

test("two projects that link one repository write a comment each", async () => {
  const app = githubApp();
  const deps = fakeDeps({
    commits: new Map([
      [
        HEAD,
        { sandboxVersionId: null, diff: diffOf("tools/refund_order.py"), diffTruncated: false },
      ],
    ]),
    versions: new Map(),
    evals: [REFUNDS],
    agents: [SUPPORT],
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
