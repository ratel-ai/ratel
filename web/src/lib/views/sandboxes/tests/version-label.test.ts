import assert from "node:assert/strict";
import { test } from "node:test";
import { repeatedVersionIds, type VersionLabelInput, versionLabel } from "../version-label";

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

test("a branch with a pull request names the version by its branch, then the pull request number", () => {
  const label = of({
    origin: origin({ branch: "fix/refunds", pullRequest: 123, pullRequestTitle: "Fix refunds" }),
  });
  assert.equal(label.primary, "fix/refunds");
  assert.equal(label.kind, "branch");
  assert.equal(label.pullRequest, 123);
  assert.equal(label.secondary, "37c84fb");
  assert.equal(label.text, "fix/refunds (#123 Fix refunds), 37c84fb");
  assert.equal(label.title, "#123 Fix refunds · fix/refunds · 37c84fb · version 7c720893");
});

test("a pull request with no known branch names the version by its number; its title stays in the tooltip", () => {
  const label = of({ origin: origin({ pullRequest: 9, pullRequestTitle: "Fix X" }) });
  assert.deepEqual(
    [label.primary, label.kind, label.pullRequest, label.secondary],
    ["#9", "pull_request", null, "37c84fb"],
  );
  assert.equal(label.text, "#9 Fix X, 37c84fb");
  assert.equal(label.title, "#9 Fix X · 37c84fb · version 7c720893");
  const bare = of({ origin: origin({ pullRequest: 9 }) });
  assert.deepEqual([bare.primary, bare.text], ["#9", "#9, 37c84fb"]);
});

test("a branch alone names the version", () => {
  const label = of({ origin: origin({ branch: "main" }) });
  assert.deepEqual(
    [label.primary, label.kind, label.pullRequest, label.secondary],
    ["main", "branch", null, "37c84fb"],
  );
  assert.equal(label.text, "main, 37c84fb");
  assert.equal(label.title, "main · 37c84fb · version 7c720893");
  const titleless = of({ origin: origin({ branch: "main", pullRequest: 9 }) });
  assert.equal(titleless.text, "main (#9), 37c84fb");
  assert.equal(titleless.title, "#9 · main · 37c84fb · version 7c720893");
});

test("with no origin the short commit names the version; with no commit, the version id", () => {
  const commit = of();
  assert.deepEqual(
    [commit.primary, commit.kind, commit.secondary, commit.pullRequest],
    ["37c84fb", "commit", null, null],
  );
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

test("two pushes of one dirty HEAD, or two CI runs of one pull request, differ by their version id", () => {
  const dirty = [of({ dirty: true }), of({ dirty: true, id: `aaaaaaaa${ID.slice(8)}` })];
  assert.equal(dirty[0].text, dirty[1].text, "the label alone cannot tell them apart");
  const pr = origin({ pullRequest: 12, pullRequestTitle: "Fix X" });
  const rows: VersionLabelInput[] = [
    { id: ID, commit: SHA, dirty: false, origin: pr },
    { id: `aaaaaaaa${ID.slice(8)}`, commit: SHA, dirty: false, origin: pr },
    { id: `bbbbbbbb${ID.slice(8)}`, commit: SHA, dirty: true, origin: null },
  ];
  const repeated = repeatedVersionIds(rows);
  assert.deepEqual([...repeated].sort(), [rows[0].id, rows[1].id].sort());
  const first = versionLabel(rows[0], { withId: true });
  const second = versionLabel(rows[1], { withId: true });
  assert.equal(first.id, "7c720893");
  assert.equal(first.text, "#12 Fix X, 37c84fb, version 7c720893");
  assert.equal(second.text, "#12 Fix X, 37c84fb, version aaaaaaaa");
  assert.equal(versionLabel(rows[2], { withId: true }).text, "37c84fb*, version bbbbbbbb");
});

test("a label that names the version by its id does not repeat the id", () => {
  const label = versionLabel({ id: ID, commit: null, dirty: false }, { withId: true });
  assert.deepEqual([label.primary, label.id, label.text], ["7c720893", null, "7c720893"]);
  assert.equal(of().id, null, "without withId the id stays in the tooltip only");
});

test("two versions that look the same are repeated, even when only one knows the pull request title", () => {
  const rows: VersionLabelInput[] = [
    {
      id: ID,
      commit: SHA,
      dirty: false,
      origin: origin({ branch: "main", pullRequest: 9, pullRequestTitle: "Fix X" }),
    },
    {
      id: `aaaaaaaa${ID.slice(8)}`,
      commit: SHA,
      dirty: false,
      origin: origin({ branch: "main", pullRequest: 9 }),
    },
  ];
  assert.deepEqual([...repeatedVersionIds(rows)].sort(), rows.map((row) => row.id).sort());
});
