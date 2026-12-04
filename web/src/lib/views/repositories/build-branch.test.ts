import assert from "node:assert/strict";
import { test } from "node:test";
import { buildBranchLine, buildBranchLines, ratelBuilds } from "./build-branch";

test("Ratel builds a simulated agent and a Build on Ratel image, not an image from CI", () => {
  assert.equal(ratelBuilds({ sandboxPath: "simulated", imageSource: null }), true);
  assert.equal(ratelBuilds({ sandboxPath: "image", imageSource: "ratel_build" }), true);
  assert.equal(ratelBuilds({ sandboxPath: "image", imageSource: "ci" }), false);
  assert.equal(ratelBuilds({ sandboxPath: "image", imageSource: null }), false);
  assert.equal(ratelBuilds({ sandboxPath: null, imageSource: null }), false);
  // A missing agent is not built, whatever its path.
  assert.equal(
    ratelBuilds({ sandboxPath: "simulated", imageSource: null, status: "missing" }),
    false,
  );
});

test("a repository Ratel builds from names the branch and what starts a build", () => {
  assert.equal(
    buildBranchLine({ fullName: "acme/agents", defaultBranch: "ratel-sandbox" }, true),
    "acme/agents builds ratel-sandbox, its default branch. Pushes to it that change the folder of an agent Ratel builds start its build.",
  );
});

test("a repository Ratel builds nothing from promises no build", () => {
  const line = buildBranchLine({ fullName: "acme/agents", defaultBranch: "main" }, false);
  assert.equal(line, "acme/agents: Ratel finds agents on main, its default branch.");
  assert.doesNotMatch(line, /build/);
});

test("several repositories make one line each; none makes nothing", () => {
  const lines = buildBranchLines([
    { fullName: "acme/a", defaultBranch: "main", builds: true },
    { fullName: "acme/b", defaultBranch: "trunk", builds: false },
  ]);
  assert.match(lines, /^acme\/a builds main, .* acme\/b: Ratel finds agents on trunk, /);
  assert.equal(buildBranchLines([]), "");
});
