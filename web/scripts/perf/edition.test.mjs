import assert from "node:assert/strict";
import { test } from "node:test";
import { branchName, eeRefFor, givenEeRefs, seededTarget } from "./edition.mjs";

test("--ee-ref once is for both refs, twice is base then head", () => {
  assert.deepEqual(givenEeRefs(), [undefined, undefined]);
  assert.deepEqual(givenEeRefs(["main"]), ["main", "main"]);
  assert.deepEqual(givenEeRefs(["a", "b"]), ["a", "b"]);
  assert.throws(() => givenEeRefs(["a", "b", "c"]), /once .* or twice/);
});

test("a ref's branch name: HEAD is the checked-out branch, a commit names none", () => {
  assert.equal(branchName("HEAD", "beluga/rtl-516"), "beluga/rtl-516");
  assert.equal(branchName("HEAD", ""), null);
  assert.equal(branchName("main", "x"), "main");
  assert.equal(branchName("origin/feat/a", "x"), "feat/a");
  assert.equal(branchName("refs/heads/feat/a", "x"), "feat/a");
  assert.equal(branchName("a8739a0b", "x"), null);
  assert.equal(branchName("HEAD~1", "x"), null);
});

test("the ratel-platform ref: the given one, else the same-name branch, else main", () => {
  const has =
    (...names) =>
    (name) =>
      names.includes(name);
  const choose = (ref, exists, given) =>
    eeRefFor(ref, { given, currentBranch: "beluga/perf", exists });
  // Given wins, even when a branch of the same name exists.
  assert.equal(choose("HEAD", has("beluga/perf", "main"), "v2"), "v2");
  // The same-name branch: the checked-out one for HEAD, local before origin's.
  assert.equal(choose("HEAD", has("beluga/perf", "main")), "beluga/perf");
  assert.equal(choose("HEAD", has("origin/beluga/perf", "main")), "origin/beluga/perf");
  assert.equal(choose("feat/x", has("feat/x", "main")), "feat/x");
  // No such branch, or a commit: main, else origin's main.
  assert.equal(choose("HEAD", has("main", "origin/main")), "main");
  assert.equal(choose("a8739a0b", has("beluga/perf", "origin/main")), "origin/main");
  assert.throws(() => choose("HEAD", has()), /give --ee-ref/);
});

test("the seeded project of each edition; the environment's ids win", () => {
  const seed = {
    projectId: "oss-p",
    dashboardId: "oss-d",
    cloud: { projectId: "cloud-p", dashboardId: "cloud-d" },
  };
  assert.deepEqual(seededTarget(seed, "oss"), { projectId: "oss-p", dashboardId: "oss-d" });
  assert.deepEqual(seededTarget(seed, "cloud"), { projectId: "cloud-p", dashboardId: "cloud-d" });
  assert.deepEqual(seededTarget(seed, "cloud", { PERF_PROJECT_ID: "p", PERF_DASHBOARD_ID: "d" }), {
    projectId: "p",
    dashboardId: "d",
  });
  assert.throws(
    () => seededTarget({ projectId: "oss-p", dashboardId: "oss-d" }, "cloud"),
    /perf:seed --cloud/,
  );
});
