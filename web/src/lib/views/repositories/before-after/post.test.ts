import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeGitHubApp } from "../github/fake";
import type { EvalTarget } from "../selection/select";
import type { AgentFacts } from "./agents";
import { runBeforeAfter } from "./check";
import { commentMarkerOf } from "./comment";
import { advanceChecks } from "./drain";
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
  /** The sandbox whose image each head commit has; none when absent. */
  image?: string;
  /** Where that image stands. */
  status?: string;
  /** The tools that it declares. */
  tools?: string[];
}) {
  const app = githubApp();
  const version = {
    id: "v-head",
    sandbox: options.image ?? "",
    status: options.status ?? "preparing",
    tools: options.tools ?? [],
  };
  const deps = fakeDeps({
    commits: new Map(
      Object.entries(options.diffs).map(([sha, diff]) => [
        sha,
        { sandboxVersionId: options.image ? "v-head" : null, diff, diffTruncated: false },
      ]),
    ),
    versions: new Map(options.image ? [["v-head", version]] : []),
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
    imageReady: () => {
      version.status = "ready";
    },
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
  assert.match(comment.body, /\*\*Support agent\*\* \(`agents\/support`\)/);
  assert.match(comment.body, /code in `agent.py`/);
  assert.doesNotMatch(comment.body, /Billing agent/);
  assert.match(
    comment.body,
    /A merge is not a deploy\.\*\* Once a release or deploy runs this code/,
  );
  assert.match(comment.body, /\(errors, cost, quality\) in \[Agent health\]/);
});

test("a prompt or a tool change is named in the comment", async () => {
  const pr = pullRequest({
    diffs: { [HEAD]: diffOf("prompts/system.md", "tools/refund_order.py") },
  });
  await pr.push(HEAD);
  const [comment] = pr.comments();
  assert.ok(comment, "a comment is written");
  assert.match(comment.body, /prompt `prompts\/system.md`/);
  assert.match(comment.body, /tool `refund_order`/);
});

test("an agent change with evals shows the before/after section", async () => {
  const pr = pullRequest({ diffs: { [HEAD]: diffOf("tools/refund_order.py") } });
  await pr.push(HEAD);
  const [comment] = pr.comments();
  assert.match(comment.body, /#### 🧪 Evals/);
  assert.match(comment.body, /\| Refunds \| uses refund\\_order \|/);
});

test("an agent change with no evals shows no evals section", async () => {
  const pr = pullRequest({ diffs: { [HEAD]: diffOf("tools/refund_order.py") }, evals: [] });
  await pr.push(HEAD);
  const [comment] = pr.comments();
  assert.ok(comment, "a comment is written");
  assert.match(comment.body, /tool `refund_order`/);
  assert.doesNotMatch(comment.body, /[Ee]val/);
});

test("a commit with nothing to write ends the comment of the commit before, and writes no own one", async () => {
  const pr = pullRequest({
    diffs: { [HEAD]: diffOf("tools/refund_order.py"), [NEXT]: diffOf("README.md") },
  });
  await pr.push(HEAD);
  assert.match(pr.comments()[0].body, /Ratel waits for the image of `aaaaaaa`/);
  await pr.push(NEXT);
  const [comment, ...others] = pr.comments();
  assert.deepEqual(others, []);
  assert.match(comment.body, /### Ratel · `aaaaaaa`/);
  assert.match(comment.body, /⏭️ Skipped: a newer commit \(ccccccc\) supersedes it\./);
  assert.doesNotMatch(comment.body, /waits for the image/);
});

/** Two commits whose images are ready, with the drain step; `next` is what the second one has. */
function twoCommits(next: "nothing" | "an image") {
  const app = githubApp();
  const ready = (id: string) => ({ id, sandbox: "support", status: "ready", tools: [] });
  const commit = (id: string | null, diff: string | null) => ({
    sandboxVersionId: id,
    diff,
    diffTruncated: false,
    branch: "main",
  });
  const change = diffOf("tools/refund_order.py");
  const world = {
    commits: new Map([
      [BASE, commit("v-base", null)],
      [HEAD, commit("v-head", change)],
      [NEXT, next === "nothing" ? commit(null, diffOf("src/x.py")) : commit("v-next", change)],
    ]),
    versions: new Map(["v-base", "v-head", "v-next"].map((id) => [id, ready(id)] as const)),
    evals: [REFUNDS],
    agents: [],
  };
  const deps = fakeDeps(world);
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
    deps,
    post,
    body: () => (app.comments.get("acme/agents") ?? [])[0]?.body ?? "",
    push: (headSha: string) =>
      runBeforeAfter("p1", { repositoryId: 4242, pullRequest: 12, headSha, baseSha: BASE }, deps),
    endRuns: () =>
      [...deps.runs.states.keys()].forEach((id) => {
        deps.runs.states.set(id, "completed");
      }),
    drain: () =>
      advanceChecks({
        checks: deps.checks,
        runs: deps.runs,
        headVersion: async () => null,
        queue: async () => undefined,
        post,
        now: deps.now,
      }),
  };
}

test("the runs of a commit end its comment also when a newer commit has nothing to write", async () => {
  const pr = twoCommits("nothing");
  await pr.push(HEAD);
  assert.match(pr.body(), /Ratel runs 1 eval/);
  await pr.push(NEXT);
  pr.endRuns();
  await pr.drain();
  assert.match(pr.body(), /### Ratel · `aaaaaaa`/);
  assert.match(pr.body(), /\*\*Verdict: /);
  assert.doesNotMatch(pr.body(), /Ratel runs 1 eval/);
});

test("an older check never covers the comment of a newer one", async () => {
  const pr = twoCommits("an image");
  await pr.push(HEAD);
  await pr.push(NEXT);
  const [older] = pr.deps.checks.all;
  assert.match(pr.body(), /### Ratel · `ccccccc`/);
  pr.endRuns();
  await pr.drain();
  assert.equal(older.state, "done");
  const result = await pr.post(older.id);
  assert.deepEqual(result, { posted: false, reason: "a newer check writes it" });
  assert.match(pr.body(), /### Ratel · `ccccccc`/);
});

test("a newer check that writes at the same time as an older one has the last word", async () => {
  const pr = twoCommits("an image");
  await pr.push(HEAD);
  const [older] = pr.deps.checks.all;
  const upsert = pr.app.upsertIssueComment.bind(pr.app);
  // The newer check writes while the write of the older one is on its way.
  pr.app.upsertIssueComment = async (...input) => {
    pr.app.upsertIssueComment = upsert;
    await pr.push(NEXT);
    return upsert(...input);
  };
  await pr.post(older.id);
  assert.match(pr.body(), /### Ratel · `ccccccc`/);
});

test("a check that ends while its first comment is on its way still says why no eval runs", async () => {
  const pr = pullRequest({
    diffs: { [HEAD]: diffOf("tools/send_email.py") },
    agents: [],
    image: "support",
    tools: ["refund_order", "send_email"],
  });
  const upsert = pr.app.upsertIssueComment.bind(pr.app);
  // A second job of the check finds that no eval runs, before the first one knows its comment.
  pr.app.upsertIssueComment = async (...input) => {
    pr.app.upsertIssueComment = upsert;
    pr.imageReady();
    await pr.push(HEAD);
    return upsert(...input);
  };
  await pr.push(HEAD);
  const [comment, ...others] = pr.comments();
  assert.deepEqual(others, []);
  assert.match(comment.body, /⏭️ Skipped: No eval runs: .*send\\_email/);
});

test("an image with evals to run gets a comment in a repository where Ratel found no agent", async () => {
  const diffs = { [HEAD]: diffOf("src/chat/route.ts") };
  const pr = pullRequest({ diffs, agents: [], image: "support" });
  await pr.push(HEAD);
  const [comment] = pr.comments();
  assert.ok(comment, "a comment is written");
  assert.match(comment.body, /#### 🧪 Evals/);
  assert.match(comment.body, /\| Refunds \| /);
  assert.doesNotMatch(comment.body, /agents? changed/);
  // The image arrived: the comment must not ask for a push.
  assert.match(
    comment.body,
    /Ratel prepares the image of `aaaaaaa`\. The evals start when it is ready\./,
  );
});

test("the comment says that Ratel prepares an image once a push sends it, and asks for a push of a retired one", async () => {
  const diffs = { [HEAD]: diffOf("tools/refund_order.py") };
  for (const [status, words] of [
    ["uploading", /Ratel prepares the image/],
    ["uploaded", /Ratel prepares the image/],
    ["preparing", /Ratel prepares the image/],
    ["retired", /Ratel waits for the image/],
  ] as const) {
    const pr = pullRequest({ diffs, image: "support", status });
    await pr.push(HEAD);
    assert.match(pr.comments()[0].body, words, status);
  }
});

test("an image gets no comment when Ratel knows the agents and the change touches none", async () => {
  const pr = pullRequest({
    diffs: { [HEAD]: diffOf("src/tools/send_email.ts") },
    agents: [{ ...SUPPORT, folder: "agents/support" }],
    image: "support",
  });
  await pr.push(HEAD);
  assert.deepEqual(pr.comments(), []);
});

test("with no changed agent, no image or no eval to run gets no comment", async () => {
  const diffs = { [HEAD]: diffOf("src/chat/route.ts") };
  const billing = { ...REFUNDS, sandbox: "billing" };
  for (const pr of [
    pullRequest({ diffs, agents: [] }),
    pullRequest({ diffs, agents: [], image: "support", evals: [] }),
    pullRequest({ diffs, agents: [], image: "support", evals: [billing] }),
    pullRequest({ diffs: { [HEAD]: diffOf("README.md") }, agents: [], image: "support" }),
  ]) {
    await pr.push(HEAD);
    assert.deepEqual(pr.comments(), []);
  }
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
