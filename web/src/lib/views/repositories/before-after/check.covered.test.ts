import assert from "node:assert/strict";
import { test } from "node:test";
import { runBeforeAfter } from "./check";
import { advanceChecks } from "./drain";
import { diffOf, type FakeWorld, fakeDeps } from "./fakes";

/** Nightly lane: cases of `check.test.ts` that `before-after.integration.test.ts` covers. */

const PROJECT = "p1";
const HEAD = "a".repeat(40);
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

test("a version that is still building waits too", async () => {
  const versions = world().versions;
  versions.set("v-head", { id: "v-head", sandbox: "support", status: "building", tools: [] });
  const deps = fakeDeps(world({ versions }));
  const result = await runBeforeAfter(PROJECT, payload(), deps);
  assert.ok("state" in result);
  assert.equal(result.state, "waiting_image");
});

test("the drain step queues a waiting check once the head version is ready", async () => {
  const w = world();
  w.versions.set("v-head", { id: "v-head", sandbox: "support", status: "building", tools: [] });
  const deps = fakeDeps(w);
  await runBeforeAfter(PROJECT, payload(), deps);
  const step = drainDeps(deps, w, deps.now());
  await advanceChecks(step.drain);
  assert.deepEqual(step.queued, []);
  w.versions.set("v-head", { id: "v-head", sandbox: "support", status: "ready", tools: [] });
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
