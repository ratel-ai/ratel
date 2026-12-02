import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import type { getDb } from "@/lib/platform/db/client";
import { eventSourceContract } from "../contract-support";
import { createDrizzleEventStore } from "../store";
import { eventsTestDb, ORG, OTHER_PROJECT, PROJECT, window } from "../test-support";
import { githubEventSource } from "./github";

let client: PGlite;
let db: () => ReturnType<typeof getDb>;

const SHA = "a1b2c3d".padEnd(40, "0");
const FAILED_SHA = "f".repeat(40);
const AGENT = "44444444-4444-4444-8444-444444444444";

before(async () => {
  ({ client, db } = await eventsTestDb());
  await client.exec(`
    insert into project_repositories (project_id, repository_id, full_name, default_branch, linked_by) values
      ('${PROJECT}', 4242, 'acme/support-agent', 'main', 'u'),
      ('${OTHER_PROJECT}', 4242, 'acme/support-agent', 'main', 'u');
    insert into github_events (project_id, repository_id, delivery_id, type, action, sha, branch,
        pull_request, actor_login, environment, conclusion, occurred_at, code_agent_ids, summary, received_at) values
      ('${PROJECT}', 4242, 'd-push', 'push', null, '${SHA}', 'main', null, 'octo', null, null,
        '2026-11-30T09:00:00Z', '{${AGENT}}', '{"repository":"acme/support-agent","headMessage":"Route refunds","commits":2}', '2026-11-30T09:00:05Z'),
      ('${PROJECT}', 4242, 'd-pr', 'pull_request', 'opened', '${SHA}', 'feat/refunds', 12, 'octo', null, null,
        '2026-11-30T09:05:00Z', '{}', '{"repository":"acme/support-agent","title":"Refunds"}', '2026-11-30T09:05:05Z'),
      ('${PROJECT}', 4242, 'd-deploy', 'deployment', 'created', '${SHA}', 'main', null, 'octo', 'production', null,
        '2026-11-30T09:10:00Z', '{}', '{"repository":"acme/support-agent"}', '2026-11-30T09:10:05Z'),
      ('${PROJECT}', 4242, 'd-deploy-status', 'deployment_status', 'created', '${FAILED_SHA}', 'main', null, 'octo', 'production', 'failure',
        '2026-11-30T09:20:00Z', '{}', '{"repository":"acme/support-agent"}', '2026-11-30T09:20:05Z'),
      ('${PROJECT}', 4242, 'd-check', 'check_suite', 'completed', '${SHA}', 'main', null, 'octo', null, 'success',
        '2026-11-30T09:30:00Z', '{}', '{"repository":"acme/support-agent"}', '2026-11-30T09:30:05Z'),
      ('${PROJECT}', 4242, 'd-run', 'workflow_run', 'completed', '${FAILED_SHA}', 'feat/refunds', 12, 'octo', null, 'failure',
        '2026-11-30T09:31:00Z', '{}', '{"repository":"acme/support-agent"}', '2026-11-30T09:31:05Z'),
      ('${PROJECT}', 4242, 'd-review', 'review', 'submitted', '${SHA}', 'feat/refunds', 12, 'octo', null, 'approved',
        '2026-11-30T09:32:00Z', '{}', '{"repository":"acme/support-agent"}', '2026-11-30T09:32:05Z'),
      ('${OTHER_PROJECT}', 4242, 'd-other', 'push', null, '${SHA}', 'main', null, 'octo', null, null,
        '2026-11-30T09:00:00Z', '{}', '{"repository":"acme/support-agent"}', '2026-11-30T09:00:05Z');
  `);
});

beforeEach(async () => {
  await client.exec("delete from agent_events");
});

after(async () => {
  await client.close();
});

const flagOn = async (organizationIds: string[]) => organizationIds;
const source = (allowed = flagOn) => githubEventSource(db, { allowed });

eventSourceContract("github", {
  source: () => source(),
  store: () => createDrizzleEventStore(db()),
  window,
  otherProjectId: OTHER_PROJECT,
  typePrefix: "github.",
});

test("github: push, pull request, deployment, deployment status and failed checks, one event each, in the order received", async () => {
  const events = await source().collect(window());
  assert.deepEqual(
    events.map((event) => [event.type, event.dedupeKey]),
    [
      ["github.push", "github:d-push"],
      ["github.pull_request", "github:d-pr"],
      ["github.deployment", "github:d-deploy"],
      ["github.deployment_status", "github:d-deploy-status"],
      ["github.check", "github:d-run"],
    ],
  );
});

test("github: a push names its repository, commit, branch, actor and code agents", async () => {
  const [push] = await source().collect(window());
  assert.equal(push?.organizationId, ORG);
  assert.equal(push?.severity, "low");
  assert.deepEqual(push?.subjects, [
    { kind: "repository", id: "4242", name: "acme/support-agent" },
    { kind: "commit", id: SHA, name: "a1b2c3d" },
    { kind: "code_agent", id: AGENT },
  ]);
  assert.deepEqual(push?.payload, {
    deliveryId: "d-push",
    githubType: "push",
    repositoryId: 4242,
    repository: "acme/support-agent",
    defaultBranch: "main",
    onDefaultBranch: true,
    action: null,
    sha: SHA,
    branch: "main",
    pullRequest: null,
    actor: "octo",
    environment: null,
    conclusion: null,
    codeAgentIds: [AGENT],
    summary: { repository: "acme/support-agent", headMessage: "Route refunds", commits: 2 },
  });
});

test("github: a failed deployment is high, a failed check medium, with environment and conclusion", async () => {
  const events = await source().collect(window());
  const status = events.find((event) => event.type === "github.deployment_status");
  assert.equal(status?.severity, "high");
  assert.equal(status?.payload.environment, "production");
  assert.equal(status?.payload.conclusion, "failure");
  const run = events.find((event) => event.dedupeKey === "github:d-run");
  assert.equal(run?.severity, "medium");
  assert.deepEqual(run?.subjects, [
    { kind: "repository", id: "4242", name: "acme/support-agent" },
    { kind: "commit", id: FAILED_SHA, name: "fffffff" },
    { kind: "pull_request", id: "4242#12", name: "#12" },
  ]);
  assert.equal(status?.payload.deploymentKey, `production:${FAILED_SHA}:failed`);
});

test("github: collecting twice writes each delivery once", async () => {
  const store = createDrizzleEventStore(db());
  assert.equal(await store.record(await source().collect(window())), 5);
  assert.equal(await store.record(await source().collect(window())), 0);
  const rows = await client.query<{ n: number }>(
    "select count(*)::int as n from agent_events where source = 'github'",
  );
  assert.equal(rows.rows[0]?.n, 5);
});

test("github: with githubRepositories off, the source reads and writes nothing", async () => {
  let asked: string[] = [];
  const off = async (organizationIds: string[]) => {
    asked = organizationIds;
    return [];
  };
  assert.deepEqual(await source(off).collect(window()), []);
  assert.deepEqual(asked, [ORG]);
});

test("github: a repository the project no longer links gives no event", async () => {
  await client.exec(`delete from project_repositories where project_id = '${PROJECT}'`);
  try {
    assert.deepEqual(await source().collect(window()), []);
  } finally {
    await client.exec(`
      insert into project_repositories (project_id, repository_id, full_name, default_branch, linked_by)
      values ('${PROJECT}', 4242, 'acme/support-agent', 'main', 'u');
    `);
  }
});

test("github: a check that passed gives no event, so a busy pipeline does not fill the outbox", async () => {
  const events = await source().collect(window());
  assert.equal(
    events.some((event) => event.dedupeKey === "github:d-check"),
    false,
  );
});

/** A delivery that GitHub sent again long after its event: it occurred at 07:00, it came at 09:40. */
async function withLateDelivery(run: () => Promise<void>) {
  await client.exec(`
    insert into github_events (project_id, repository_id, delivery_id, type, sha, branch,
        occurred_at, summary, received_at) values
      ('${PROJECT}', 4242, 'd-old', 'push', '${SHA}', 'main', '2026-11-30T07:00:00Z',
        '{"repository":"acme/support-agent"}', '2026-11-30T09:40:00Z');
  `);
  try {
    await run();
  } finally {
    await client.exec("delete from github_events where delivery_id = 'd-old'");
  }
}

test("github: an event received now with an occurredAt of 3 hours ago is collected", async () => {
  await withLateDelivery(async () => {
    const events = await source().collect(window());
    const late = events.find((event) => event.dedupeKey === "github:d-old");
    assert.equal(late?.occurredAt.toISOString(), "2026-11-30T07:00:00.000Z");
  });
});

test("github: a delivery received in the last seconds waits for the next pass", async () => {
  await withLateDelivery(async () => {
    const early = { ...window(), now: new Date("2026-11-30T09:40:05Z") };
    const events = await source().collect(early);
    assert.equal(
      events.some((event) => event.dedupeKey === "github:d-old"),
      false,
    );
    assert.ok(events.some((event) => event.dedupeKey === "github:d-run"));
  });
});

test("github: a pass reads at most its row limit, and the next pass goes on after it", async () => {
  await client.exec("delete from agent_event_cursors");
  const store = createDrizzleEventStore(db());
  const limited = githubEventSource(db, { allowed: flagOn, limit: 2 });
  const seen: string[] = [];
  try {
    for (let pass = 0; pass < 4; pass++) {
      const events = await limited.collect(window());
      assert.ok(events.length <= 2, "at most the limit");
      await store.record(events);
      await limited.commit?.(events);
      seen.push(...events.map((event) => event.dedupeKey));
    }
    assert.deepEqual(seen, [
      "github:d-push",
      "github:d-pr",
      "github:d-deploy",
      "github:d-deploy-status",
      "github:d-run",
    ]);
    // A collect that was not committed (its write failed) is read again.
    await client.exec("delete from agent_event_cursors");
    const first = await limited.collect(window());
    const again = await limited.collect(window());
    assert.deepEqual(
      again.map((event) => event.dedupeKey),
      first.map((event) => event.dedupeKey),
    );
  } finally {
    await client.exec("delete from agent_event_cursors");
  }
});
