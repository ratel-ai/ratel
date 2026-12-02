import assert from "node:assert/strict";
import { test } from "node:test";
import type { GithubEventFilter, GithubEventView } from "@/lib/views/repositories";
import { changesBeforeAlert, lastFiredAt } from "./changes";

const FIRED = new Date("2026-11-30T11:00:00Z");

function event(
  id: string,
  fields: Partial<GithubEventView> & Pick<GithubEventView, "type" | "occurredAt">,
): GithubEventView {
  return {
    id,
    repositoryId: 4242,
    action: null,
    sha: "a".repeat(40),
    branch: "main",
    pullRequest: null,
    actorLogin: "octo",
    environment: null,
    conclusion: null,
    codeAgentIds: [],
    summary: { repository: "acme/support-agent" },
    ...fields,
  };
}

/** The events the port holds for the hour before the alert. */
const EVENTS: GithubEventView[] = [
  event("push", {
    type: "push",
    occurredAt: "2026-11-30T10:10:00.000Z",
    sha: "1".repeat(40),
    summary: { repository: "acme/support-agent", headMessage: "Tighten the refund tool" },
  }),
  event("deleted-branch", { type: "push", occurredAt: "2026-11-30T10:12:00.000Z", sha: null }),
  event("opened", {
    type: "pull_request",
    action: "opened",
    occurredAt: "2026-11-30T10:15:00.000Z",
    pullRequest: 13,
  }),
  event("merged", {
    type: "pull_request",
    action: "closed",
    conclusion: "merged",
    occurredAt: "2026-11-30T10:20:00.000Z",
    sha: "4".repeat(40),
    branch: "fix/refunds",
    pullRequest: 12,
    summary: { repository: "acme/support-agent", title: "Never refund an order twice" },
  }),
  event("pending", {
    type: "deployment_status",
    conclusion: "in_progress",
    environment: "production",
    occurredAt: "2026-11-30T10:30:00.000Z",
  }),
  event("deployed", {
    type: "deployment_status",
    conclusion: "success",
    environment: "production",
    actorLogin: "deploy-bot",
    occurredAt: "2026-11-30T10:35:00.000Z",
    sha: "3".repeat(40),
    summary: {},
  }),
];

test("the alert lists the pushes, merged pull requests and finished deployments, newest first", async () => {
  const asked: GithubEventFilter[] = [];
  const changes = await changesBeforeAlert("project-1", FIRED, async (_projectId, filter) => {
    asked.push(filter);
    return EVENTS;
  });
  assert.deepEqual(asked, [
    {
      types: ["push", "pull_request", "deployment_status"],
      since: new Date("2026-11-30T10:00:00Z"),
      until: FIRED,
      // The most the port gives: the filter below drops events, so 100 could hide a merge.
      limit: 500,
    },
  ]);
  assert.deepEqual(changes, [
    {
      id: "deployed",
      kind: "deployment",
      repository: null,
      sha: "3".repeat(40),
      branch: "main",
      pullRequest: null,
      actor: "deploy-bot",
      environment: "production",
      conclusion: "success",
      title: null,
      occurredAt: "2026-11-30T10:35:00.000Z",
      href: null,
    },
    {
      id: "merged",
      kind: "merge",
      repository: "acme/support-agent",
      sha: "4".repeat(40),
      branch: "fix/refunds",
      pullRequest: 12,
      actor: "octo",
      environment: null,
      conclusion: null,
      title: "Never refund an order twice",
      occurredAt: "2026-11-30T10:20:00.000Z",
      href: "https://github.com/acme/support-agent/pull/12",
    },
    {
      id: "push",
      kind: "push",
      repository: "acme/support-agent",
      sha: "1".repeat(40),
      branch: "main",
      pullRequest: null,
      actor: "octo",
      environment: null,
      conclusion: null,
      title: "Tighten the refund tool",
      occurredAt: "2026-11-30T10:10:00.000Z",
      href: `https://github.com/acme/support-agent/commit/${"1".repeat(40)}`,
    },
  ]);
});

test("the alert fired at its newest change to alerting", () => {
  assert.deepEqual(
    lastFiredAt([
      { toState: "ok", at: "2026-11-30T12:00:00Z" },
      { toState: "alerting", at: "2026-11-30T11:00:00Z" },
      { toState: "alerting", at: new Date("2026-11-30T09:00:00Z") },
    ]),
    FIRED,
  );
  assert.equal(lastFiredAt([{ toState: "no_data", at: "2026-11-30T12:00:00Z" }]), null);
});
