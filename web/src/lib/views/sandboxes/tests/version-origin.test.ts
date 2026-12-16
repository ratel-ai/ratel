import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_BRANCH_CHARS, MAX_TITLE_CHARS, versionOriginOf } from "../domain/origin";

const COMMIT = "a".repeat(40);

test("a CI push of a pull request gives its branch, number and title", () => {
  assert.deepEqual(
    versionOriginOf({
      commit: COMMIT,
      dirty: false,
      branch: "fix/refund-once",
      pullRequest: 12,
      title: "Never refund an order twice",
    }),
    { branch: "fix/refund-once", pullRequest: 12, pullRequestTitle: "Never refund an order twice" },
  );
});

test("the title of a push with no pull request is a commit message, not a pull request title", () => {
  assert.deepEqual(
    versionOriginOf({
      commit: COMMIT,
      dirty: false,
      branch: "main",
      pullRequest: null,
      title: "Bump deps",
    }),
    { branch: "main", pullRequest: null, pullRequestTitle: null },
  );
});

test("an explicit pullRequestTitle wins over title", () => {
  const origin = versionOriginOf({
    commit: COMMIT,
    dirty: false,
    pullRequest: 7,
    title: "Commit line",
    pullRequestTitle: "The PR",
  });
  assert.equal(origin?.pullRequestTitle, "The PR");
});

test("a push with only commit and dirty, or no git, has no origin", () => {
  assert.equal(versionOriginOf({ commit: COMMIT, dirty: true }), null);
  assert.equal(versionOriginOf(undefined), null);
  assert.equal(versionOriginOf(null), null);
  assert.equal(versionOriginOf("main"), null);
});

test("a detached HEAD, an empty branch or a ref prefix are read as Git names them", () => {
  for (const branch of ["HEAD", "", "   ", "refs/heads/"]) {
    assert.equal(versionOriginOf({ commit: COMMIT, dirty: false, branch }), null, branch);
  }
  assert.equal(
    versionOriginOf({ commit: COMMIT, dirty: false, branch: "refs/heads/feat/x" })?.branch,
    "feat/x",
  );
});

test("a value of the wrong type, a control character or a bad number is dropped, never refused", () => {
  for (const pullRequest of [0, -1, 1.5, "12", 2 ** 31, Number.NaN]) {
    assert.equal(
      versionOriginOf({ commit: COMMIT, dirty: false, pullRequest, title: "t" }),
      null,
      String(pullRequest),
    );
  }
  assert.equal(versionOriginOf({ commit: COMMIT, dirty: false, branch: 42 }), null);
  assert.equal(versionOriginOf({ commit: COMMIT, dirty: false, branch: "a\u0000b" }), null);
  assert.equal(versionOriginOf({ commit: COMMIT, dirty: false, branch: "a\nb" }), null);
});

test("a branch over the limit is dropped; a long or multi-line title keeps its first line, cut", () => {
  const long = "b".repeat(MAX_BRANCH_CHARS + 1);
  assert.equal(versionOriginOf({ commit: COMMIT, dirty: false, branch: long }), null);
  const kept = "b".repeat(MAX_BRANCH_CHARS);
  assert.equal(versionOriginOf({ commit: COMMIT, dirty: false, branch: kept })?.branch, kept);

  const origin = versionOriginOf({
    commit: COMMIT,
    dirty: false,
    pullRequest: 3,
    title: `  ${"t".repeat(MAX_TITLE_CHARS + 50)}\nsecond line`,
  });
  assert.equal(origin?.pullRequestTitle?.length, MAX_TITLE_CHARS);
  assert.equal(
    versionOriginOf({ commit: COMMIT, dirty: false, pullRequest: 3, title: "a\u0007b" })
      ?.pullRequestTitle,
    "ab",
  );
  assert.equal(
    versionOriginOf({ commit: COMMIT, dirty: false, pullRequest: 3, title: " \n" })
      ?.pullRequestTitle,
    null,
  );
});
