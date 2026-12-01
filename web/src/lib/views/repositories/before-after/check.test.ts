import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeGitHubApp } from "../github/fake";
import { IMAGE_WAIT_MS, RUN_START_GRACE_MS, runBeforeAfter } from "./check";
import { advanceChecks } from "./drain";
import { diffOf, type FakeWorld, fakeDeps } from "./fakes";

const PROJECT = "p1";
const HEAD = "a".repeat(40);
const NEXT = "c".repeat(40);
const BASE = "b".repeat(40);

const payload = (headSha = HEAD) => ({
  repositoryId: 4242,
  pullRequest: 12,
  headSha,
  baseSha: BASE,
});

function world(over: Partial<FakeWorld> = {}): FakeWorld {
  return {
    commits: new Map([
      [BASE, { sandboxVersionId: "v-base", diff: null, diffTruncated: false, branch: "main" }],
      [
        HEAD,
        { sandboxVersionId: "v-head", diff: diffOf("tools/refund_order.py"), diffTruncated: false },
      ],
    ]),
    versions: new Map([
      ["v-base", { id: "v-base", status: "ready", tools: ["refund_order"] }],
      ["v-head", { id: "v-head", status: "ready", tools: ["refund_order"] }],
    ]),
    evals: [
      {
        id: "e-refunds",
        name: "Refunds",
        tools: ["refund_order"],
        rows: [{ id: "r1", tools: ["refund_order"] }],
      },
      { id: "e-greet", name: "Greeting", tools: [], rows: [{ id: "r2", tools: [] }] },
    ],
    ...over,
  };
}

test("a head commit with a ready version runs the selected evals before and after", async () => {
  const deps = fakeDeps(world());
  const result = await runBeforeAfter(PROJECT, payload(), deps);
  assert.ok("checkId" in result);
  assert.equal(result.state, "running");
  assert.deepEqual(deps.runs.started, [
    { evalIds: ["e-refunds"], versionId: "v-base" },
    { evalIds: ["e-refunds"], versionId: "v-head" },
  ]);
  const [check] = deps.checks.all;
  assert.equal(check.beforeVersionId, "v-base");
  assert.equal(check.afterVersionId, "v-head");
  assert.deepEqual(check.runs, [
    {
      evalId: "e-refunds",
      eval: "Refunds",
      before: "exp-e-refunds@v-base",
      after: "exp-e-refunds@v-head",
      reused: false,
      error: null,
    },
  ]);
  assert.match(check.selection?.evals[0]?.reasons.join(" ") ?? "", /refund_order/);
});

test("a tool the head version declares and no eval uses is named untested", async () => {
  const commits = world().commits;
  commits.set(HEAD, {
    sandboxVersionId: "v-head",
    diff: diffOf("tools/cancel_order.py"),
    diffTruncated: false,
  });
  const versions = world().versions;
  versions.set("v-head", {
    id: "v-head",
    status: "ready",
    tools: ["refund_order", "cancel_order"],
  });
  const deps = fakeDeps(world({ commits, versions }));
  await runBeforeAfter(PROJECT, payload(), deps);
  assert.deepEqual(deps.checks.all[0].selection?.untestedTools, ["cancel_order"]);
});

test("a selection made while the image was missing is made again with the version's tools", async () => {
  const commits = world().commits;
  commits.set(HEAD, {
    sandboxVersionId: null,
    diff: diffOf("tools/cancel_order.py"),
    diffTruncated: false,
  });
  const versions = world().versions;
  versions.set("v-head", {
    id: "v-head",
    status: "ready",
    tools: ["refund_order", "cancel_order"],
  });
  const deps = fakeDeps(world({ commits, versions }));
  const waiting = await runBeforeAfter(PROJECT, payload(), deps);
  assert.ok("state" in waiting);
  assert.equal(waiting.state, "waiting_image");
  commits.set(HEAD, {
    diff: diffOf("tools/cancel_order.py"),
    diffTruncated: false,
    sandboxVersionId: "v-head",
  });
  await runBeforeAfter(PROJECT, payload(), deps);
  assert.deepEqual(deps.checks.all[0].selection?.untestedTools, ["cancel_order"]);
});

test("with no pushed diff, the lines of GitHub's comparison name the changed tool", async () => {
  const app = new FakeGitHubApp().addRepository(77, {
    id: 4242,
    fullName: "acme/agents",
    defaultBranch: "main",
    private: true,
    commits: {
      [BASE]: { "src/agent.ts": "const tools = {\n  refund_order,\n};\n" },
      [HEAD]: { "src/agent.ts": "const tools = {\n  refund_order,\n  cancel_order,\n};\n" },
    },
  });
  const commits = world().commits;
  commits.set(HEAD, { sandboxVersionId: "v-head", diff: null, diffTruncated: false });
  const versions = world().versions;
  versions.set("v-head", {
    id: "v-head",
    status: "ready",
    tools: ["refund_order", "cancel_order"],
  });
  const deps = fakeDeps(world({ commits, versions }), { app });
  await runBeforeAfter(PROJECT, payload(), deps);
  const [check] = deps.checks.all;
  assert.equal(check.selection?.from, "github");
  assert.deepEqual(check.selection?.change.tools, ["cancel_order"]);
  assert.deepEqual(check.selection?.untestedTools, ["cancel_order"]);
});

test("a change the evals do not touch ends skipped, with no run", async () => {
  const commits = world().commits;
  commits.set(HEAD, {
    sandboxVersionId: "v-head",
    diff: diffOf("README.md"),
    diffTruncated: false,
  });
  const deps = fakeDeps(world({ commits }));
  const result = await runBeforeAfter(PROJECT, payload(), deps);
  assert.ok("state" in result);
  assert.equal(result.state, "skipped");
  assert.equal(deps.checks.all[0].selection?.mode, "none");
  assert.deepEqual(deps.runs.started, []);
});

test("a head commit with no version waits for its image for 30 minutes", async () => {
  const commits = world().commits;
  commits.delete(HEAD);
  const deps = fakeDeps(world({ commits }));
  const result = await runBeforeAfter(PROJECT, payload(), deps);
  assert.ok("state" in result);
  assert.equal(result.state, "waiting_image");
  const [check] = deps.checks.all;
  assert.match(check.reason ?? "", /waiting for the image of aaaaaaa/);
  assert.equal(check.waitUntil?.getTime(), deps.now().getTime() + IMAGE_WAIT_MS);
  // Without a diff of its own, the change is not known: every eval is selected.
  assert.equal(check.selection?.mode, "all");
  assert.deepEqual(deps.runs.started, []);
});

test("a version that is still building waits too", async () => {
  const versions = world().versions;
  versions.set("v-head", { id: "v-head", status: "building", tools: [] });
  const deps = fakeDeps(world({ versions }));
  const result = await runBeforeAfter(PROJECT, payload(), deps);
  assert.ok("state" in result);
  assert.equal(result.state, "waiting_image");
});

test("a finished run of an eval on the before version is reused", async () => {
  const deps = fakeDeps(world());
  deps.runs.finishedRuns.set("e-refunds@v-base", "exp-earlier");
  await runBeforeAfter(PROJECT, payload(), deps);
  assert.deepEqual(deps.runs.started, [{ evalIds: ["e-refunds"], versionId: "v-head" }]);
  assert.equal(deps.checks.all[0].runs[0].before, "exp-earlier");
  assert.equal(deps.checks.all[0].runs[0].reused, true);
});

test("the base commit without a version takes the newest ready version of the default branch", async () => {
  const commits = world().commits;
  commits.set(BASE, { sandboxVersionId: null, diff: null, diffTruncated: false, branch: "main" });
  commits.set("d".repeat(40), {
    sandboxVersionId: "v-main",
    diff: null,
    diffTruncated: false,
    branch: "main",
  });
  const versions = world().versions;
  versions.set("v-main", { id: "v-main", status: "ready", tools: [] });
  const deps = fakeDeps(world({ commits, versions }));
  await runBeforeAfter(PROJECT, payload(), deps);
  assert.equal(deps.checks.all[0].beforeVersionId, "v-main");
});

test("a newer commit of the pull request supersedes the older check", async () => {
  const commits = world().commits;
  commits.delete(HEAD);
  commits.set(NEXT, {
    sandboxVersionId: "v-head",
    diff: diffOf("tools/refund_order.py"),
    diffTruncated: false,
  });
  const deps = fakeDeps(world({ commits }));
  await runBeforeAfter(PROJECT, payload(HEAD), deps);
  await runBeforeAfter(PROJECT, payload(NEXT), deps);
  const [older, newer] = deps.checks.all;
  assert.equal(older.state, "skipped");
  assert.equal(newer.state, "running");

  // The older commit's image arrives late: its check stays skipped and starts nothing.
  const started = deps.runs.started.length;
  const late = await runBeforeAfter(PROJECT, payload(HEAD), deps);
  assert.deepEqual(late, { skipped: "the check is skipped" });
  assert.equal(deps.runs.started.length, started);
});

test("a check that already runs is not started twice", async () => {
  const deps = fakeDeps(world());
  await runBeforeAfter(PROJECT, payload(), deps);
  const again = await runBeforeAfter(PROJECT, payload(), deps);
  assert.deepEqual(again, { skipped: "the check is running" });
  assert.equal(deps.runs.started.length, 2);
});

test("the flag off or an unlinked repository starts nothing", async () => {
  const off = fakeDeps(world(), { enabled: async () => false });
  assert.deepEqual(await runBeforeAfter(PROJECT, payload(), off), {
    skipped: "githubRepositories is off",
  });
  const unlinked = fakeDeps(world(), { link: async () => null });
  assert.deepEqual(await runBeforeAfter(PROJECT, payload(), unlinked), {
    skipped: "repository not linked",
  });
  assert.equal(off.checks.all.length + unlinked.checks.all.length, 0);
});

function drainDeps(deps: ReturnType<typeof fakeDeps>, w: FakeWorld, at: Date) {
  const queued: string[] = [];
  return {
    queued,
    drain: {
      checks: deps.checks,
      runs: deps.runs,
      headVersion: async (check: { headSha: string }) => {
        const id = w.commits.get(check.headSha)?.sandboxVersionId;
        return id ? (w.versions.get(id) ?? null) : null;
      },
      queue: async (check: { headSha: string }) => queued.push(check.headSha),
      enabled: async () => true,
      now: () => at,
    },
  };
}

test("the drain step times out a check that waited past wait_until", async () => {
  const w = world();
  w.commits.delete(HEAD);
  const deps = fakeDeps(w);
  await runBeforeAfter(PROJECT, payload(), deps);

  const early = drainDeps(deps, w, new Date(deps.now().getTime() + IMAGE_WAIT_MS - 1));
  await advanceChecks(early.drain);
  assert.equal(deps.checks.all[0].state, "waiting_image");

  const late = drainDeps(deps, w, new Date(deps.now().getTime() + IMAGE_WAIT_MS));
  assert.deepEqual(await advanceChecks(late.drain), {
    timedOut: 1,
    requeued: 0,
    done: 0,
    failed: 0,
  });
  assert.equal(deps.checks.all[0].state, "timed_out");
  assert.match(deps.checks.all[0].reason ?? "", /no image of aaaaaaa arrived in 30 minutes/);
});

test("the drain step queues a waiting check once the head version is ready", async () => {
  const w = world();
  w.versions.set("v-head", { id: "v-head", status: "building", tools: [] });
  const deps = fakeDeps(w);
  await runBeforeAfter(PROJECT, payload(), deps);
  const step = drainDeps(deps, w, deps.now());
  await advanceChecks(step.drain);
  assert.deepEqual(step.queued, []);
  w.versions.set("v-head", { id: "v-head", status: "ready", tools: [] });
  await advanceChecks(step.drain);
  assert.deepEqual(step.queued, [HEAD]);
});

test("the drain step closes a check when each of its runs ended", async () => {
  const w = world();
  const deps = fakeDeps(w);
  await runBeforeAfter(PROJECT, payload(), deps);
  const step = drainDeps(deps, w, deps.now());
  deps.runs.states.set("exp-e-refunds@v-base", "completed");
  await advanceChecks(step.drain);
  assert.equal(deps.checks.all[0].state, "running");
  deps.runs.states.set("exp-e-refunds@v-head", "completed");
  await advanceChecks(step.drain);
  assert.equal(deps.checks.all[0].state, "done");
});

test("a selection made with no known change is made again once the push sends the diff", async () => {
  const w = world();
  w.commits.delete(HEAD);
  const deps = fakeDeps(w);
  await runBeforeAfter(PROJECT, payload(), deps);
  assert.equal(deps.checks.all[0].selection?.from, "unknown");
  w.commits.set(HEAD, {
    sandboxVersionId: "v-head",
    diff: diffOf("tools/refund_order.py"),
    diffTruncated: false,
  });
  await runBeforeAfter(PROJECT, payload(), deps);
  assert.equal(deps.checks.all[0].selection?.from, "diff");
  assert.deepEqual(
    deps.runs.started.map((one) => one.evalIds),
    [["e-refunds"], ["e-refunds"]],
  );
});

test("a check that another job already claimed starts no runs", async () => {
  const deps = fakeDeps(world());
  deps.checks.claim = async () => false;
  const result = await runBeforeAfter(PROJECT, payload(), deps);
  assert.deepEqual(result, { skipped: "another job started the check" });
  assert.deepEqual(deps.runs.started, []);
});

test("the drain step moves a check it passes over to the back of the line", async () => {
  const w = world();
  w.commits.delete(HEAD);
  const deps = fakeDeps(w);
  await runBeforeAfter(PROJECT, payload(), deps);
  const touched: string[] = [];
  const step = drainDeps(deps, w, deps.now());
  await advanceChecks({
    ...step.drain,
    enabled: async () => false,
    checks: {
      ...deps.checks,
      update: async (id, patch) => {
        touched.push(`${id}:${JSON.stringify(patch)}`);
      },
    },
  });
  assert.deepEqual(touched, ["check-1:{}"]);
});

test("runs that throw while they start fail the check with a reason and post its comment (A5-1)", async () => {
  const posted: string[] = [];
  const deps = fakeDeps(world(), {
    post: async (checkId) => {
      posted.push(checkId);
    },
  });
  deps.runs.start = async () => {
    throw new Error("connection reset");
  };

  const result = await runBeforeAfter(PROJECT, payload(), deps);

  assert.deepEqual(result, {
    checkId: "check-1",
    state: "failed",
    reason: "the runs did not start (Error)",
  });
  assert.equal(deps.checks.all[0].state, "failed");
  assert.deepEqual(posted, ["check-1"]);
});

test("the drain step fails a running check with no runs after the grace time, never done (A5-1)", async () => {
  const w = world();
  const deps = fakeDeps(w);
  await runBeforeAfter(PROJECT, payload(), deps);
  // A worker died between the claim and the runs: the check runs with no runs.
  Object.assign(deps.checks.all[0], { state: "running", runs: [], waitUntil: null });
  deps.checks.all[0].waitUntil = new Date(deps.now().getTime() + RUN_START_GRACE_MS);

  const early = drainDeps(deps, w, new Date(deps.now().getTime() + RUN_START_GRACE_MS - 1));
  await advanceChecks(early.drain);
  assert.equal(deps.checks.all[0].state, "running");

  const late = drainDeps(deps, w, new Date(deps.now().getTime() + RUN_START_GRACE_MS));
  assert.deepEqual(await advanceChecks(late.drain), {
    timedOut: 0,
    requeued: 0,
    done: 0,
    failed: 1,
  });
  assert.equal(deps.checks.all[0].state, "failed");
  assert.match(deps.checks.all[0].reason ?? "", /no run started/);
});

test("a claim gives the runs the grace time to start (A5-1)", async () => {
  const deps = fakeDeps(world());
  let claimedUntil: Date | null = null;
  const claim = deps.checks.claim;
  deps.checks.claim = async (id, startBy) => {
    claimedUntil = startBy;
    return claim(id, startBy);
  };
  await runBeforeAfter(PROJECT, payload(), deps);
  assert.deepEqual(claimedUntil, new Date(deps.now().getTime() + RUN_START_GRACE_MS));
  // Once the runs started, the check has no deadline.
  assert.equal(deps.checks.all[0].waitUntil, null);
});
