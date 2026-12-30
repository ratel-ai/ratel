import assert from "node:assert/strict";
import { test } from "node:test";
import { REASON_TEXT } from "../builder/domain/state";
import {
  type Check,
  runBeforeAfter,
  SOURCE_BUILD_WAIT_MS,
  type SourceBuildFacts,
  versionToWaitFor,
} from "./check";
import { renderComment } from "./comment";
import { diffOf, type FakeWorld, fakeDeps } from "./fakes";

/** The before/after of a `Build on Ratel` agent: it waits for the source build of the head commit. */
const PROJECT = "p1";
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const NOW = new Date("2026-11-30T10:00:00Z");
const payload = { repositoryId: 4242, pullRequest: 12, headSha: HEAD, baseSha: BASE };
const LINKS = { origin: "https://app.ratel.sh" };

function world(headStatus: string | null): FakeWorld {
  const versions = new Map([
    ["v-base", { id: "v-base", sandbox: "support", status: "ready", tools: ["refund_order"] }],
  ]);
  if (headStatus)
    versions.set("v-head", {
      id: "v-head",
      sandbox: "support",
      status: headStatus,
      tools: ["refund_order"],
    });
  return {
    commits: new Map([
      [BASE, { sandboxVersionId: "v-base", diff: null, diffTruncated: false, branch: "main" }],
      [
        HEAD,
        {
          sandboxVersionId: headStatus ? "v-head" : null,
          diff: diffOf("tools/refund_order.py"),
          diffTruncated: false,
        },
      ],
    ]),
    versions,
    evals: [
      {
        id: "e1",
        name: "Refunds",
        tools: ["refund_order"],
        rows: [{ id: "r", tools: ["refund_order"] }],
      },
    ],
  };
}

const facts = (build: Extract<SourceBuildFacts, { mode: "ratel_build" }>["build"]) => async () =>
  ({ mode: "ratel_build", build }) as SourceBuildFacts;

test("while the source build of the head commit runs, the check waits with no 30-minute rule and the comment says Ratel builds", async () => {
  const deps = fakeDeps(world("preparing"), {
    sourceBuild: facts({ id: "build-1", state: "building", reason: null }),
  });
  const result = await runBeforeAfter(PROJECT, payload, deps);
  assert.ok("checkId" in result);
  assert.equal(result.state, "waiting_image");
  const [check] = deps.checks.all;
  assert.equal(check.sourceBuildId, "build-1");
  assert.equal(check.waitUntil?.getTime(), NOW.getTime() + SOURCE_BUILD_WAIT_MS);
  const comment = renderComment(check, {}, LINKS);
  assert.match(comment, /Ratel builds the image of `aaaaaaa`/);
  assert.match(comment, /\/project\/p1\/sandbox-builds\/build-1/);
  assert.doesNotMatch(comment, /ratel push --ci/);
});

test("when the source build is ready the check runs at once", async () => {
  const deps = fakeDeps(world("ready"), {
    sourceBuild: facts({ id: "build-1", state: "ready", reason: null }),
  });
  const result = await runBeforeAfter(PROJECT, payload, deps);
  assert.ok("checkId" in result);
  assert.equal(result.state, "running");
  assert.equal(deps.runs.started.length, 2);
});

test("a failed source build fails the check with its reason and a link to the build", async () => {
  const deps = fakeDeps(world("failed"), {
    sourceBuild: facts({ id: "build-9", state: "failed", reason: "timeout" }),
  });
  const result = await runBeforeAfter(PROJECT, payload, deps);
  assert.ok("checkId" in result);
  assert.equal(result.state, "failed");
  const [check] = deps.checks.all as Check[];
  assert.equal(check.reason, REASON_TEXT.timeout);
  const comment = renderComment(check, {}, LINKS);
  assert.match(
    comment,
    /The build on Ratel of `aaaaaaa` failed: The build passed its limit of 20 minutes/,
  );
  assert.match(
    comment,
    /\[Read the build\]\(https:\/\/app\.ratel\.sh\/project\/p1\/sandbox-builds\/build-9\)/,
  );
});

test("the check waits for the build of each touched agent, also when one image is ready", async () => {
  const w = world("ready");
  let build = { id: "build-2", state: "building", reason: null };
  const deps = fakeDeps(w, { sourceBuild: async () => ({ mode: "ratel_build", build }) as never });
  const first = await runBeforeAfter(PROJECT, payload, deps);
  assert.ok("checkId" in first);
  assert.equal(first.state, "waiting_image");
  assert.equal(deps.runs.started.length, 0);
  // The drain step does not queue it each minute: the end of the build does. Its longer limit for
  // an image that Ratel prepares holds.
  assert.deepEqual(await versionToWaitFor(deps.checks.all[0], deps), { status: "preparing" });
  build = { ...build, state: "ready" };
  assert.equal((await versionToWaitFor(deps.checks.all[0], deps))?.id, "v-head");
  await runBeforeAfter(PROJECT, payload, deps);
  assert.equal(deps.checks.all[0].state, "running");
});

test("a build that still runs keeps a check whose first image has no touched eval", async () => {
  const w = world("ready");
  w.evals = [{ ...w.evals[0], sandbox: "billing" }];
  const facts_ = { mode: "ratel_build", build: { id: "b", state: "queued", reason: null } };
  const deps = fakeDeps(w, { sourceBuild: async () => facts_ as never });
  await runBeforeAfter(PROJECT, payload, deps);
  assert.equal(deps.checks.all[0].state, "waiting_image");
});

test("a failed build of one touched agent is never hidden by the ready image of another", async () => {
  const failed = async () => ({
    mode: "ratel_build" as const,
    build: { id: "build-9", state: "failed", reason: "timeout" as const },
  });
  // Only the agent whose build failed has evals that the change touches.
  const none = world("ready");
  none.evals = [{ ...none.evals[0], sandbox: "billing" }];
  const lost = fakeDeps(none, { sourceBuild: failed });
  await runBeforeAfter(PROJECT, payload, lost);
  assert.equal(lost.checks.all[0].state, "failed");
  assert.equal(lost.checks.all[0].reason, REASON_TEXT.timeout);

  // Both have evals: the ones of the ready image run, and the comment names the failed build.
  const both = world("ready");
  both.evals = [both.evals[0], { ...both.evals[0], id: "e2", sandbox: "billing" }];
  const deps = fakeDeps(both, { sourceBuild: failed });
  await runBeforeAfter(PROJECT, payload, deps);
  const [check] = deps.checks.all;
  assert.equal(check.state, "running");
  for (const state of ["running", "done"] as const) {
    const comment = renderComment({ ...check, state }, {}, LINKS);
    assert.match(comment, /The build of another agent failed, so its evals did not run/);
    assert.match(comment, /sandbox-builds\/build-9/);
  }
});

test("a head commit that started no source build skips the check", async () => {
  const deps = fakeDeps(world(null), { sourceBuild: facts(null) });
  const result = await runBeforeAfter(PROJECT, payload, deps);
  assert.ok("checkId" in result);
  assert.equal(result.state, "skipped");
  assert.equal(deps.runs.started.length, 0);
});

test("a ci repository keeps the 30-minute wait for ratel push --ci", async () => {
  const deps = fakeDeps(world(null), { sourceBuild: async () => ({ mode: "ci" }) });
  const result = await runBeforeAfter(PROJECT, payload, deps);
  assert.ok("checkId" in result);
  assert.equal(result.state, "waiting_image");
  const [check] = deps.checks.all;
  assert.equal(check.sourceBuildId ?? null, null);
  assert.match(renderComment(check, {}, LINKS), /ratel push --ci/);
});

test("a check of a source build that timed out links the build and gives no CI steps", async () => {
  const deps = fakeDeps(world("failed"), {
    sourceBuild: facts({ id: "build-9", state: "failed", reason: "timeout" }),
  });
  await runBeforeAfter(PROJECT, payload, deps);
  const [check] = deps.checks.all as Check[];
  const comment = renderComment({ ...check, state: "timed_out" }, {}, LINKS);
  assert.match(comment, /The build on Ratel of `aaaaaaa` did not get ready in time/);
  assert.match(comment, /sandbox-builds\/build-9/);
  assert.doesNotMatch(comment, /ratel push --ci/);
});
