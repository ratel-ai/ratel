import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeGitHubApp } from "../github/fake";
import { IMAGE_WAIT_MS, RUN_START_GRACE_MS, runBeforeAfter, versionToWaitFor } from "./check";
import { ARRIVED_WAIT_MS, advanceChecks } from "./drain";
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
      ["v-base", { id: "v-base", sandbox: "support", status: "ready", tools: ["refund_order"] }],
      ["v-head", { id: "v-head", sandbox: "support", status: "ready", tools: ["refund_order"] }],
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
    sandbox: "support",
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
    sandbox: "support",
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
    sandbox: "support",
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
  versions.set("v-main", { id: "v-main", sandbox: "support", status: "ready", tools: [] });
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

test("a newer commit leaves the check of an older one that runs: its runs end it", async () => {
  const commits = world().commits;
  commits.delete(NEXT);
  const deps = fakeDeps(world({ commits }));
  await runBeforeAfter(PROJECT, payload(HEAD), deps);
  await runBeforeAfter(PROJECT, payload(NEXT), deps);
  assert.deepEqual(
    deps.checks.all.map(({ state }) => state),
    ["running", "waiting_image"],
  );
});

test("a check that already runs is not started twice", async () => {
  const deps = fakeDeps(world());
  await runBeforeAfter(PROJECT, payload(), deps);
  const again = await runBeforeAfter(PROJECT, payload(), deps);
  assert.deepEqual(again, { skipped: "the check is running" });
  assert.equal(deps.runs.started.length, 2);
});

test("an unlinked repository starts nothing", async () => {
  const unlinked = fakeDeps(world(), { link: async () => null });
  assert.deepEqual(await runBeforeAfter(PROJECT, payload(), unlinked), {
    skipped: "repository not linked",
  });
  assert.equal(unlinked.checks.all.length, 0);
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
  assert.match(
    deps.checks.all[0].reason ?? "",
    /no image of aaaaaaa arrived in 30 minutes\. This is normal/,
  );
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

/** A project with two sandboxes: `support` (the pull request's) and `billing`. */
function twoSandboxes(evals: FakeWorld["evals"]): FakeWorld {
  const w = world({ evals });
  w.versions.set("v-billing", { id: "v-billing", sandbox: "billing", status: "ready", tools: [] });
  return w;
}

const evalOn = (id: string, sandbox: string | null): FakeWorld["evals"][number] => ({
  id,
  name: id,
  sandbox,
  tools: ["refund_order"],
  rows: [{ id: `r-${id}`, tools: ["refund_order"] }],
});

test("a check runs and shows only the evals of its sandbox, and the evals with no sandbox", async () => {
  const w = twoSandboxes([
    evalOn("own", "support"),
    evalOn("other", "billing"),
    evalOn("any", null),
  ]);
  const deps = fakeDeps(w);
  await runBeforeAfter(PROJECT, payload(), deps);
  const [check] = deps.checks.all;
  assert.equal(check.state, "running");
  assert.deepEqual(
    check.runs.map(({ evalId }) => evalId),
    ["own", "any"],
  );
  assert.deepEqual(
    check.selection?.evals.map(({ id }) => id),
    ["own", "any"],
  );
  assert.ok(deps.runs.started.every(({ evalIds }) => !evalIds.includes("other")));
});

test("with no eval of its sandbox, the check is skipped and the reason names the sandbox", async () => {
  const deps = fakeDeps(twoSandboxes([evalOn("other", "billing")]));
  await runBeforeAfter(PROJECT, payload(), deps);
  const [check] = deps.checks.all;
  assert.equal(check.state, "skipped");
  assert.equal(check.reason, "No eval runs: no eval uses the sandbox support.");
  assert.deepEqual(deps.runs.started, []);
});

test("a commit with images of two sandboxes runs for the one with evals, in each order of the pushes", async () => {
  for (const order of [
    ["v-billing", "v-head"],
    ["v-head", "v-billing"],
  ]) {
    const w = twoSandboxes([evalOn("own", "support")]);
    const head = { diff: diffOf("tools/refund_order.py"), diffTruncated: false };
    w.versions.set("v-billing", {
      id: "v-billing",
      sandbox: "billing",
      status: "uploading",
      tools: [],
    });
    w.commits.set(HEAD, { ...head, sandboxVersionId: order[0], versionIds: [order[0]] });
    const deps = fakeDeps(w);
    if (order[0] === "v-billing") {
      await runBeforeAfter(PROJECT, payload(), deps);
      assert.equal(deps.checks.all[0].state, "waiting_image", "the other image can still come");
    }
    // The row of the commit names the last push. Both images are ready.
    w.versions.set("v-billing", {
      id: "v-billing",
      sandbox: "billing",
      status: "ready",
      tools: [],
    });
    w.commits.set(HEAD, { ...head, sandboxVersionId: order[1], versionIds: [order[1], order[0]] });
    await runBeforeAfter(PROJECT, payload(), deps);
    assert.equal(deps.checks.all[0].state, "running", order.join());
    assert.equal(deps.checks.all[0].afterVersionId, "v-head");
  }
});

test("a commit with images of two sandboxes with evals runs for the one that the change touches", async () => {
  const billing = { ...evalOn("other", "billing"), tools: ["issue_invoice"], rows: [] };
  // Without `refund_order` in its options, the classifier reads the file as not the agent's.
  const classify = async () => async () => ({ kind: "outside" as const, confidence: 1 });
  const head = { diff: diffOf("tools/refund_order.py"), diffTruncated: false };
  const w = twoSandboxes([evalOn("own", "support"), billing]);
  const versionOf = (status: string) => ({
    id: "v-billing",
    sandbox: "billing",
    status,
    tools: [],
  });

  // The image of billing comes first: the check waits, as the one of support can still come.
  w.versions.set("v-billing", versionOf("uploading"));
  w.commits.set(HEAD, { ...head, sandboxVersionId: "v-billing" });
  const deps = fakeDeps(w, { classify });
  await runBeforeAfter(PROJECT, payload(), deps);
  assert.equal(deps.checks.all[0].state, "waiting_image");

  // Both are ready, and billing is the newest.
  w.versions.set("v-billing", versionOf("ready"));
  w.commits.set(HEAD, {
    ...head,
    sandboxVersionId: "v-billing",
    versionIds: ["v-billing", "v-head"],
  });
  await runBeforeAfter(PROJECT, payload(), deps);
  assert.equal(deps.checks.all[0].state, "running");
  assert.equal(deps.checks.all[0].afterVersionId, "v-head");

  // Only billing has an image: the change touches none of its evals.
  w.commits.set(HEAD, { ...head, sandboxVersionId: "v-billing" });
  const alone = fakeDeps(w, { classify });
  await runBeforeAfter(PROJECT, payload(), alone);
  assert.equal(alone.checks.all[0].state, "skipped");
});

test("the drain step follows the sandbox that the check chose, not another one of the commit", async () => {
  const w = twoSandboxes([evalOn("own", "support")]);
  const head = w.commits.get(HEAD);
  assert.ok(head);
  w.versions.set("v-head", { id: "v-head", sandbox: "support", status: "uploading", tools: [] });
  w.commits.set(HEAD, { ...head, versionIds: ["v-billing", "v-head"] });
  const deps = fakeDeps(w);
  await runBeforeAfter(PROJECT, payload(), deps);
  const [check] = deps.checks.all;
  assert.equal((await versionToWaitFor(check, deps))?.id, "v-head");
  assert.equal((await versionToWaitFor({ ...check, selection: null }, deps))?.id, "v-billing");
});

test("a selection made before the sandbox is known is made again for that sandbox", async () => {
  const w = twoSandboxes([evalOn("own", "support"), evalOn("other", "billing")]);
  const head = w.commits.get(HEAD);
  assert.ok(head);
  w.commits.set(HEAD, { ...head, sandboxVersionId: null });
  const deps = fakeDeps(w);
  await runBeforeAfter(PROJECT, payload(), deps);
  assert.equal(deps.checks.all[0].selection?.evals.length, 2);
  // The image is not ready yet, but its version names the sandbox.
  w.commits.set(HEAD, head);
  w.versions.set("v-head", { id: "v-head", sandbox: "support", status: "preparing", tools: [] });
  await runBeforeAfter(PROJECT, payload(), deps);
  assert.equal(deps.checks.all[0].state, "waiting_image");
  assert.deepEqual(
    deps.checks.all[0].selection?.evals.map(({ id }) => id),
    ["own"],
  );
});

test("the version before is never a version of another sandbox", async () => {
  const w = twoSandboxes([evalOn("own", "support")]);
  const commit = { diff: null, diffTruncated: false, branch: "main" };
  // The base commit has a version of the other sandbox, and so has the newest commit of main.
  w.commits.set(BASE, { ...commit, sandboxVersionId: "v-billing" });
  w.commits.set("1".repeat(40), { ...commit, sandboxVersionId: "v-base" });
  w.commits.set("2".repeat(40), { ...commit, sandboxVersionId: "v-billing" });
  const deps = fakeDeps(w);
  await runBeforeAfter(PROJECT, payload(), deps);
  assert.equal(deps.checks.all[0].beforeVersionId, "v-base");

  w.commits.delete("1".repeat(40));
  const none = fakeDeps(w);
  await runBeforeAfter(PROJECT, payload(), none);
  assert.equal(none.checks.all[0].state, "failed");
  assert.equal(
    none.checks.all[0].reason,
    "no ready version of the sandbox support at bbbbbbb or on main",
  );
});

test("a check does not time out while Ratel prepares its image", async () => {
  const w = world();
  const version = { id: "v-head", sandbox: "support", tools: [] };
  w.versions.set("v-head", { ...version, status: "preparing" });
  const deps = fakeDeps(w);
  await runBeforeAfter(PROJECT, payload(), deps);
  const late = drainDeps(deps, w, new Date(deps.now().getTime() + 2 * IMAGE_WAIT_MS));
  assert.equal((await advanceChecks(late.drain)).timedOut, 0);
  assert.equal(deps.checks.all[0].state, "waiting_image");
  w.versions.set("v-head", { ...version, status: "ready" });
  assert.equal((await advanceChecks(late.drain)).requeued, 1);
  // The limit for a build or a job that never ends.
  const over = drainDeps(deps, w, new Date(deps.now().getTime() + IMAGE_WAIT_MS + ARRIVED_WAIT_MS));
  assert.equal((await advanceChecks(over.drain)).timedOut, 1);
  assert.equal(
    deps.checks.all[0].reason,
    "Ratel did not prepare the image of aaaaaaa in time. Push it again to start the evals",
  );
  Object.assign(deps.checks.all[0], { state: "waiting_image", waitUntil: deps.now() });
  // An upload that stopped has no more time.
  w.versions.set("v-head", { ...version, status: "uploading" });
  assert.equal((await advanceChecks(late.drain)).timedOut, 1);
});

test("the drain step never times out a check that another job took since it read it", async () => {
  const w = world();
  w.commits.delete(HEAD);
  const deps = fakeDeps(w);
  await runBeforeAfter(PROJECT, payload(), deps);
  const late = drainDeps(deps, w, new Date(deps.now().getTime() + IMAGE_WAIT_MS));
  const { active } = deps.checks;
  deps.checks.active = async (limit) => {
    const read = (await active(limit)).map((one) => ({ ...one }));
    await deps.checks.claim(read[0].id, new Date(deps.now().getTime() + 2 * IMAGE_WAIT_MS));
    return read;
  };
  assert.equal((await advanceChecks(late.drain)).timedOut, 0);
  assert.equal(deps.checks.all[0].state, "running");
});
