import assert from "node:assert/strict";
import { test } from "node:test";
import { type VersionLabelInput, versionLabel } from "../version-label";

const ID = "7c720893-1111-4111-8111-111111111111";
const SHA = "37c84fb0a1b2c3d4e5f60718293a4b5c6d7e8f90";

const of = (over: Partial<VersionLabelInput> = {}) =>
  versionLabel({ id: ID, commit: SHA, dirty: false, origin: null, ...over });
const origin = (over: Partial<NonNullable<VersionLabelInput["origin"]>> = {}) => ({
  branch: null,
  pullRequest: null,
  pullRequestTitle: null,
  ...over,
});

test("a pull request with its title names the version; the short commit comes second", () => {
  const label = of({
    origin: origin({ branch: "fix/refunds", pullRequest: 123, pullRequestTitle: "Fix refunds" }),
  });
  assert.equal(label.primary, "#123 Fix refunds");
  assert.equal(label.kind, "pull_request");
  assert.equal(label.secondary, "37c84fb");
  assert.equal(label.text, "#123 Fix refunds (37c84fb)");
  assert.equal(label.title, "#123 Fix refunds · fix/refunds · 37c84fb · version 7c720893");
});

test("with no pull request title, a branch names the version, then a bare pull request number", () => {
  const branch = of({ origin: origin({ branch: "main", pullRequest: 9 }) });
  assert.deepEqual([branch.primary, branch.kind, branch.secondary], ["main", "branch", "37c84fb"]);
  assert.equal(branch.title, "main · #9 · 37c84fb · version 7c720893");
  const number = of({ origin: origin({ pullRequest: 9 }) });
  assert.deepEqual([number.primary, number.secondary], ["#9", "37c84fb"]);
});

test("with no origin the short commit names the version; with no commit, the version id", () => {
  const commit = of();
  assert.deepEqual([commit.primary, commit.kind, commit.secondary], ["37c84fb", "commit", null]);
  assert.equal(commit.text, "37c84fb");
  assert.equal(commit.title, "37c84fb · version 7c720893");
  const none = of({ commit: null });
  assert.deepEqual([none.primary, none.kind, none.secondary], ["7c720893", "id", null]);
  assert.equal(none.title, "version 7c720893");
});

test("uncommitted changes keep their star on the commit, wherever the commit shows", () => {
  assert.equal(of({ dirty: true }).primary, "37c84fb*");
  const branch = of({ dirty: true, origin: origin({ branch: "main" }) });
  assert.deepEqual([branch.primary, branch.secondary], ["main", "37c84fb*"]);
  assert.match(branch.title, /37c84fb\* \(uncommitted changes\)/);
});

test("two builds of the same pull request differ by their commit", () => {
  const pr = origin({ pullRequest: 5, pullRequestTitle: "Same PR" });
  const first = of({ origin: pr });
  const second = of({ origin: pr, commit: `ffffff1${SHA.slice(7)}`, id: `aaaaaaaa${ID.slice(8)}` });
  assert.equal(first.primary, second.primary);
  assert.notEqual(first.secondary, second.secondary);
  assert.notEqual(first.title, second.title);
});
