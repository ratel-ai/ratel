import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildOriginOf,
  MAX_BRANCH_CHARS,
  MAX_TITLE_CHARS,
  versionOriginOf,
} from "../domain/origin";

const COMMIT = "a".repeat(40);

// The `git` that `ratel push` sends (ratel-sdk `src/cli/ts/src/ci.ts` and `git.ts`): `--ci` on a
// pull request event, `--ci` on a push event, and a plain push.
const PR_EVENT = { commit: COMMIT, dirty: false, branch: "fix/x", pullRequest: 12, title: "Fix X" };
const PUSH_EVENT = {
  commit: COMMIT,
  dirty: false,
  branch: "main",
  pullRequest: null,
  title: "commit subject",
};

test("a CI push of a pull request keeps its branch, number and title", () => {
  assert.deepEqual(versionOriginOf(PR_EVENT), {
    branch: "fix/x",
    pullRequest: 12,
    pullRequestTitle: "Fix X",
  });
});

test("a CI push of a branch keeps the branch; its title is a commit subject and is not kept", () => {
  assert.deepEqual(versionOriginOf(PUSH_EVENT), {
    branch: "main",
    pullRequest: null,
    pullRequestTitle: null,
  });
});

test("an invalid pull request number keeps neither the number nor the title", () => {
  for (const pullRequest of [0, -1, "12", 1.5, 2 ** 31, Number.NaN]) {
    assert.deepEqual(
      versionOriginOf({ ...PR_EVENT, pullRequest }),
      { branch: "fix/x", pullRequest: null, pullRequestTitle: null },
      String(pullRequest),
    );
    assert.equal(versionOriginOf({ ...PR_EVENT, branch: undefined, pullRequest }), null);
  }
});

test("a plain push sends only commit and dirty: it has no origin; no git has none either", () => {
  assert.equal(versionOriginOf({ commit: COMMIT, dirty: true }), null);
  assert.equal(versionOriginOf(undefined), null);
  assert.equal(versionOriginOf(null), null);
  assert.equal(versionOriginOf("main"), null);
});

test("pullRequestTitle is not a field of the push protocol: only title names the pull request", () => {
  const origin = versionOriginOf({ ...PR_EVENT, title: undefined, pullRequestTitle: "Other" });
  assert.equal(origin?.pullRequestTitle, null);
});

test("a detached HEAD, an empty branch or a bare ref prefix is no branch", () => {
  for (const branch of ["HEAD", "", "   ", "refs/heads/"]) {
    assert.equal(versionOriginOf({ commit: COMMIT, dirty: false, branch }), null, branch);
  }
  assert.equal(
    versionOriginOf({ commit: COMMIT, dirty: false, branch: "refs/heads/feat/x" })?.branch,
    "feat/x",
  );
});

test("a branch of the wrong type, with a control character or over the limit is dropped", () => {
  assert.equal(versionOriginOf({ commit: COMMIT, dirty: false, branch: 42 }), null);
  assert.equal(versionOriginOf({ commit: COMMIT, dirty: false, branch: "a\u0000b" }), null);
  assert.equal(versionOriginOf({ commit: COMMIT, dirty: false, branch: "a\nb" }), null);
  const long = "b".repeat(MAX_BRANCH_CHARS + 1);
  assert.equal(versionOriginOf({ commit: COMMIT, dirty: false, branch: long }), null);
  const kept = "b".repeat(MAX_BRANCH_CHARS);
  assert.equal(versionOriginOf({ commit: COMMIT, dirty: false, branch: kept })?.branch, kept);
});

test("a long or multi-line title keeps its first line, cut, without control characters", () => {
  const title = `  ${"t".repeat(MAX_TITLE_CHARS + 50)}\nsecond line`;
  assert.equal(versionOriginOf({ ...PR_EVENT, title })?.pullRequestTitle?.length, MAX_TITLE_CHARS);
  assert.equal(versionOriginOf({ ...PR_EVENT, title: "a\u0007b" })?.pullRequestTitle, "ab");
  assert.equal(versionOriginOf({ ...PR_EVENT, title: " \n" })?.pullRequestTitle, null);
});

test("the origin of a build row is read with the same limits", () => {
  assert.deepEqual(buildOriginOf({ branch: "fix/x", pullRequest: 12, pullRequestTitle: "Fix X" }), {
    branch: "fix/x",
    pullRequest: 12,
    pullRequestTitle: "Fix X",
  });
  assert.deepEqual(buildOriginOf({ branch: null, pullRequest: 7, pullRequestTitle: null }), {
    branch: null,
    pullRequest: 7,
    pullRequestTitle: null,
  });
  assert.equal(buildOriginOf({ branch: "HEAD", pullRequest: null, pullRequestTitle: "t" }), null);
});
