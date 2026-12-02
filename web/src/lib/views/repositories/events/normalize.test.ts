import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { GITHUB_EVENT_NAMES, type NormalizedGithubEvent, normalizeGithubEvent } from "./normalize";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const NOW = new Date("2026-12-01T00:00:00Z");

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8"));
}

function normalized(name: string, payload: unknown = fixture(name)): NormalizedGithubEvent {
  const result = normalizeGithubEvent(name, payload, NOW);
  assert.ok(!("ignored" in result), `${name} was ignored`);
  return result;
}

/** The normalized fields, without the repository (the same in each fixture). */
function fields(event: NormalizedGithubEvent) {
  const { repositoryId: _, repositoryName: __, ...rest } = event;
  return { ...rest, occurredAt: event.occurredAt.toISOString() };
}

test("each kept event name has a fixture with its repository", () => {
  for (const name of Object.keys(GITHUB_EVENT_NAMES)) {
    const event = normalized(name);
    assert.equal(event.repositoryId, 4242, name);
    assert.equal(event.repositoryName, "acme/support-agent", name);
    assert.equal(event.type, GITHUB_EVENT_NAMES[name], name);
  }
});

test("push: the head on its branch, the changed paths of every commit, a small summary", () => {
  assert.deepEqual(fields(normalized("push")), {
    type: "push",
    action: null,
    sha: "2".repeat(40),
    branch: "main",
    pullRequest: null,
    actorLogin: "octo",
    environment: null,
    conclusion: null,
    occurredAt: "2026-11-30T10:00:30.000Z",
    paths: ["README.md", "agents/support/agent.py", "agents/support/tools/refund.py"],
    summary: {
      before: "1".repeat(40),
      commits: 2,
      headMessage: "Fix README typo",
      tag: null,
      created: false,
      deleted: false,
      forced: false,
    },
  });
});

test("push: its time is when it was pushed, never the commit's own date", () => {
  // The head commit was made at 07:00 and pushed at 10:00:30 (`repository.pushed_at`).
  assert.equal(normalized("push").occurredAt.toISOString(), "2026-11-30T10:00:30.000Z");
  const payload = fixture("push");
  const { pushed_at: _, ...repository } = payload.repository as Record<string, unknown>;
  // Without pushed_at, the time it was received.
  assert.equal(
    normalized("push", { ...payload, repository }).occurredAt.toISOString(),
    NOW.toISOString(),
  );
});

test("push: a deleted branch has no sha, a tag has no branch", () => {
  const deleted = normalized("push", {
    ...fixture("push"),
    after: "0".repeat(40),
    deleted: true,
    commits: [],
    head_commit: null,
  });
  assert.equal(deleted.sha, null);
  assert.equal(deleted.summary.deleted, true);
  const tag = normalized("push", { ...fixture("push"), ref: "refs/tags/v1.4.0" });
  assert.deepEqual([tag.branch, tag.summary.tag], [null, "v1.4.0"]);
});

test("pull_request: a merged pull request concludes merged with its merge commit", () => {
  assert.deepEqual(fields(normalized("pull_request")), {
    type: "pull_request",
    action: "closed",
    sha: "4".repeat(40),
    branch: "fix/refunds",
    pullRequest: 12,
    actorLogin: "octo",
    environment: null,
    conclusion: "merged",
    occurredAt: "2026-11-30T10:05:00.000Z",
    paths: null,
    summary: {
      title: "Never refund an order twice",
      baseBranch: "main",
      draft: false,
      merged: true,
      mergeCommitSha: "3".repeat(40),
    },
  });
  const opened = fixture("pull_request");
  const pr = opened.pull_request as Record<string, unknown>;
  const reopened = normalized("pull_request", {
    ...opened,
    action: "opened",
    pull_request: { ...pr, merged: false, merged_at: null, closed_at: null },
  });
  assert.deepEqual([reopened.conclusion, reopened.summary.mergeCommitSha], [null, null]);
});

test("pull_request_review: kept as review, its state is the conclusion", () => {
  assert.deepEqual(fields(normalized("pull_request_review")), {
    type: "review",
    action: "submitted",
    sha: "4".repeat(40),
    branch: "fix/refunds",
    pullRequest: 12,
    actorLogin: "reviewer",
    environment: null,
    conclusion: "approved",
    occurredAt: "2026-11-30T10:03:00.000Z",
    paths: null,
    summary: { title: "Never refund an order twice" },
  });
});

test("release: the tag, and a branch target (a sha target fills sha)", () => {
  assert.deepEqual(fields(normalized("release")), {
    type: "release",
    action: "published",
    sha: null,
    branch: "main",
    pullRequest: null,
    actorLogin: "releaser",
    environment: null,
    conclusion: null,
    occurredAt: "2026-11-30T10:11:00.000Z",
    paths: null,
    summary: { tag: "v1.4.0", name: "Support agent 1.4", draft: false, prerelease: false },
  });
  const payload = fixture("release");
  const release = payload.release as Record<string, unknown>;
  const pinned = normalized("release", {
    ...payload,
    release: { ...release, target_commitish: "5".repeat(40) },
  });
  assert.deepEqual([pinned.sha, pinned.branch], ["5".repeat(40), null]);
});

test("deployment: the commit, its ref and its environment", () => {
  assert.deepEqual(fields(normalized("deployment")), {
    type: "deployment",
    action: "created",
    sha: "3".repeat(40),
    branch: "main",
    pullRequest: null,
    actorLogin: "deploy-bot",
    environment: "production",
    conclusion: null,
    occurredAt: "2026-11-30T10:20:00.000Z",
    paths: null,
    summary: { deploymentId: 501, task: "deploy" },
  });
});

test("deployment_status: its state is the conclusion, never the deployment's payload", () => {
  const event = normalized("deployment_status");
  assert.deepEqual(fields(event), {
    type: "deployment_status",
    action: "created",
    sha: "3".repeat(40),
    branch: "main",
    pullRequest: null,
    actorLogin: "deploy-bot",
    environment: "production",
    conclusion: "success",
    occurredAt: "2026-11-30T10:25:00.000Z",
    paths: null,
    summary: { deploymentId: 501, environmentUrl: "https://support.acme.example" },
  });
});

test("workflow_run: a completed run with its conclusion and pull request", () => {
  assert.deepEqual(fields(normalized("workflow_run")), {
    type: "workflow_run",
    action: "completed",
    sha: "4".repeat(40),
    branch: "fix/refunds",
    pullRequest: 12,
    actorLogin: "dev",
    environment: null,
    conclusion: "failure",
    occurredAt: "2026-11-30T10:02:00.000Z",
    paths: null,
    summary: { runId: 7001, name: "CI", runNumber: 88, trigger: "pull_request" },
  });
  const requested = normalizeGithubEvent("workflow_run", {
    ...fixture("workflow_run"),
    action: "requested",
  });
  assert.deepEqual(requested, { ignored: "workflow_run requested" });
});

test("check_suite: a completed suite with its conclusion and App", () => {
  assert.deepEqual(fields(normalized("check_suite")), {
    type: "check_suite",
    action: "completed",
    sha: "4".repeat(40),
    branch: "fix/refunds",
    pullRequest: 12,
    actorLogin: "octo",
    environment: null,
    conclusion: "success",
    occurredAt: "2026-11-30T10:04:00.000Z",
    paths: null,
    summary: { suiteId: 6001, app: "github-actions" },
  });
  const requested = normalizeGithubEvent("check_suite", {
    ...fixture("check_suite"),
    action: "requested",
  });
  assert.deepEqual(requested, { ignored: "check_suite requested" });
});

test("an event not kept, or a payload not understood, is ignored with why", () => {
  assert.deepEqual(normalizeGithubEvent("issues", {}), { ignored: "event issues" });
  assert.deepEqual(normalizeGithubEvent("release", { action: "published" }), {
    ignored: "release payload not understood",
  });
});

test("a long title is cut to 200 characters", () => {
  const payload = fixture("pull_request");
  const pr = payload.pull_request as Record<string, unknown>;
  const event = normalized("pull_request", {
    ...payload,
    pull_request: { ...pr, title: "x".repeat(500) },
  });
  assert.equal((event.summary.title as string).length, 200);
});
