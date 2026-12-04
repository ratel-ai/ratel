import assert from "node:assert/strict";
import { test } from "node:test";
import { buildBranchLine, buildBranchLines } from "./build-branch";

test("a repository's line names the branch Ratel builds and what starts a build", () => {
  assert.equal(
    buildBranchLine({ fullName: "acme/agents", defaultBranch: "ratel-sandbox" }),
    "acme/agents builds ratel-sandbox, its default branch. Pushes to it start a build; pull requests build their head.",
  );
});

test("several repositories make one line each; none makes nothing", () => {
  const lines = buildBranchLines([
    { fullName: "acme/a", defaultBranch: "main" },
    { fullName: "acme/b", defaultBranch: "trunk" },
  ]);
  assert.match(lines, /^acme\/a builds main, .* acme\/b builds trunk, /);
  assert.equal(buildBranchLines([]), "");
});
