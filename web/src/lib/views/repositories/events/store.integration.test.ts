import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import * as platform from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import * as codeAgentSchema from "../code-agents/schema";
import { type ReceiveDeps, receiveWebhook } from "../receive";
import * as repositories from "../schema";
import { linkRepository, linksForRepository } from "../store";
import { eventRow } from "./rows";
import * as eventSchema from "./schema";
import {
  codeAgentFolders,
  insertGithubEvents,
  listGithubEvents,
  listLinkedGithubEvents,
  sweepGithubEvents,
} from "./store";

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const SUPPORT_AGENT = "44444444-4444-4444-8444-444444444444";
const BILLING_AGENT = "55555555-5555-4555-8555-555555555555";
const SECRET = "whsec_test";
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, {
    schema: { ...platform, ...repositories, ...codeAgentSchema, ...eventSchema },
  }) as unknown as ReturnType<typeof getDb>;
  await client.exec(`
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'Support', 'support'),
      ('${OTHER}', '${ORG}', 'Other', 'other');
    insert into code_agents (id, project_id, repository_id, folder, language, name, entry_point,
        framework, detected_at_sha, status) values
      ('${SUPPORT_AGENT}', '${PROJECT}', 4242, 'agents/support', 'python', 'support', 'agent.py',
        'openai-agents', '${"a".repeat(40)}', 'detected'),
      ('${BILLING_AGENT}', '${PROJECT}', 4242, 'agents/billing', 'python', 'billing', 'agent.py',
        'openai-agents', '${"a".repeat(40)}', 'detected');
  `);
  for (const projectId of [PROJECT, OTHER]) {
    await linkRepository(
      {
        projectId,
        repositoryId: 4242,
        fullName: "acme/support-agent",
        installationId: 77,
        defaultBranch: "main",
        linkedBy: "user_1",
      },
      db,
    );
  }
});
beforeEach(async () => {
  await client.exec("delete from github_events; delete from github_deliveries");
});
after(async () => {
  await client.close();
});

function body(name: string): string {
  return readFileSync(join(FIXTURES, `${name}.json`), "utf8");
}

function deps(claimed = new Set<string>()): ReceiveDeps {
  return {
    secret: SECRET,
    offForAll: () => false,
    linksForRepository: (id) => linksForRepository(id, db),
    enabled: async () => true,
    recordCommit: async () => ({ id: "commit-1", created: true }),
    storeEvents: (rows) => insertGithubEvents(rows, db),
    codeAgentFolders: (projectId, repositoryId) => codeAgentFolders(projectId, repositoryId, db),
    deliveries: {
      claim: async (delivery) => {
        if (claimed.has(delivery)) return false;
        claimed.add(delivery);
        return true;
      },
      release: async (delivery) => {
        claimed.delete(delivery);
      },
    },
  };
}

function deliver(name: string, delivery: string | null, receiveDeps: ReceiveDeps) {
  const payload = body(name);
  const signature = `sha256=${createHmac("sha256", SECRET).update(payload).digest("hex")}`;
  return receiveWebhook({ event: name, signature, body: payload, delivery }, receiveDeps);
}

async function count(projectId: string): Promise<number> {
  return (await listGithubEvents(projectId, {}, db)).length;
}

test("each kept webhook stores one normalized row per linked project", async () => {
  const names: Array<[string, string]> = [
    ["push", "push"],
    ["pull_request", "pull_request"],
    ["pull_request_review", "review"],
    ["release", "release"],
    ["deployment", "deployment"],
    ["deployment_status", "deployment_status"],
    ["workflow_run", "workflow_run"],
    ["check_suite", "check_suite"],
  ];
  const receiveDeps = deps();
  for (const [name] of names) {
    const result = await deliver(name, `delivery-${name}`, receiveDeps);
    assert.equal(result.status, 202, name);
    assert.deepEqual((result.body as { events?: unknown }).events, {
      type: names.find(([n]) => n === name)?.[1],
      stored: 2,
    });
  }
  for (const projectId of [PROJECT, OTHER]) {
    const events = await listGithubEvents(projectId, {}, db);
    assert.deepEqual(events.map((event) => event.type).sort(), names.map(([, t]) => t).sort());
  }
});

test("one delivery is stored one time per linked project, also when it comes again", async () => {
  const claimed = new Set<string>();
  await deliver("deployment_status", "delivery-1", deps(claimed));
  const again = await deliver("deployment_status", "delivery-1", deps(claimed));
  assert.deepEqual(again.body, { ignored: "delivery already handled" });
  // Without the delivery log, the unique (project, delivery) index still keeps one row.
  const unlogged = { ...deps(), deliveries: undefined };
  const third = await deliver("deployment_status", "delivery-1", unlogged);
  assert.deepEqual((third.body as { events?: unknown }).events, {
    type: "deployment_status",
    stored: 0,
  });
  assert.deepEqual([await count(PROJECT), await count(OTHER)], [1, 1]);
});

test("a delivery without an id is stored once, by the hash of its payload", async () => {
  const unlogged = { ...deps(), deliveries: undefined };
  await deliver("release", null, unlogged);
  await deliver("release", null, unlogged);
  assert.equal(await count(PROJECT), 1);
});

test("a push that touches one agent folder names that code agent only", async () => {
  await deliver("push", "delivery-push", deps());
  const [push] = await listGithubEvents(PROJECT, { types: ["push"] }, db);
  assert.deepEqual(push?.codeAgentIds, [SUPPORT_AGENT]);
  assert.deepEqual(
    (await listGithubEvents(PROJECT, { codeAgent: SUPPORT_AGENT }, db)).map((e) => e.type),
    ["push"],
  );
  assert.deepEqual(await listGithubEvents(PROJECT, { codeAgent: BILLING_AGENT }, db), []);
  // The other project has no code agents of this repository.
  const [other] = await listGithubEvents(OTHER, { types: ["push"] }, db);
  assert.deepEqual(other?.codeAgentIds, []);
});

test("listGithubEvents filters by type, time and sha, in time order, keeping the newest", async () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 10, minute));
  const sha = (digit: string) => digit.repeat(40);
  const row = (id: string, type: "push" | "deployment_status", minute: number, s: string) => ({
    ...eventRow(
      {
        repositoryId: 4242,
        repositoryName: "acme/support-agent",
        type,
        action: null,
        sha: s,
        branch: "main",
        pullRequest: null,
        actorLogin: "octo",
        environment: type === "push" ? null : "production",
        conclusion: type === "push" ? null : "success",
        occurredAt: at(minute),
        paths: null,
        summary: {},
      },
      PROJECT,
      id,
      [],
    ),
  });
  await insertGithubEvents(
    [
      row("d3", "push", 30, sha("3")),
      row("d1", "push", 10, sha("1")),
      row("d2", "deployment_status", 20, sha("2")),
    ],
    db,
  );
  const shas = (events: Array<{ sha: string | null }>) => events.map((e) => e.sha?.[0]);
  assert.deepEqual(shas(await listGithubEvents(PROJECT, {}, db)), ["1", "2", "3"]);
  assert.deepEqual(shas(await listGithubEvents(PROJECT, { types: ["push"] }, db)), ["1", "3"]);
  assert.deepEqual(shas(await listGithubEvents(PROJECT, { since: at(15), until: at(25) }, db)), [
    "2",
  ]);
  assert.deepEqual(shas(await listGithubEvents(PROJECT, { sha: "2222222" }, db)), ["2"]);
  assert.deepEqual(shas(await listGithubEvents(PROJECT, { sha: sha("3") }, db)), ["3"]);
  assert.deepEqual(await listGithubEvents(PROJECT, { sha: "22%" }, db), []);
  assert.deepEqual(shas(await listGithubEvents(PROJECT, { limit: 2 }, db)), ["2", "3"]);
  assert.deepEqual(await listGithubEvents(OTHER, {}, db), []);
});

test("the sweep deletes the events older than 90 days", async () => {
  const now = new Date("2026-11-30T12:00:00Z");
  const days = (n: number) => new Date(now.getTime() - n * 24 * 60 * 60_000);
  const base = {
    repositoryId: 4242,
    repositoryName: "acme/support-agent",
    type: "release" as const,
    action: "published",
    sha: null,
    branch: "main",
    pullRequest: null,
    actorLogin: null,
    environment: null,
    conclusion: null,
    paths: null,
    summary: {},
  };
  await insertGithubEvents(
    [
      eventRow({ ...base, occurredAt: days(91) }, PROJECT, "old", []),
      eventRow({ ...base, occurredAt: days(89) }, PROJECT, "recent", []),
    ],
    db,
  );
  assert.deepEqual(await sweepGithubEvents(now, db), { deleted: 1 });
  assert.equal(await count(PROJECT), 1);
});

test("listLinkedGithubEvents reads the events of linked repositories by when they were received, with their link", async () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 10, 30, 10, minute));
  const row = (
    projectId: string,
    deliveryId: string,
    repositoryId: number,
    minute: number,
    over: { type?: "push" | "check_suite"; conclusion?: string | null } = {},
  ) =>
    eventRow(
      {
        repositoryId,
        repositoryName: repositoryId === 4242 ? "acme/support-agent" : "acme/gone",
        type: over.type ?? "push",
        action: null,
        sha: "a".repeat(40),
        branch: "main",
        pullRequest: null,
        actorLogin: "octo",
        environment: null,
        conclusion: over.conclusion ?? null,
        // GitHub's time of the event: hours before the delivery came.
        occurredAt: at(minute - 300),
        paths: null,
        summary: { headMessage: "Fix the router" },
      },
      projectId,
      deliveryId,
      [],
    );
  await insertGithubEvents(
    [
      row(PROJECT, "late", 4242, 20),
      row(PROJECT, "early", 4242, 10),
      row(PROJECT, "edge", 4242, 5),
      row(PROJECT, "unlinked", 9999, 15),
      row(OTHER, "other", 4242, 15),
      row(PROJECT, "check-ok", 4242, 12, { type: "check_suite", conclusion: "success" }),
      row(PROJECT, "check-failed", 4242, 13, { type: "check_suite", conclusion: "failure" }),
      row(PROJECT, "last", 4242, 25),
    ],
    db,
  );
  // The store stamps `received_at` itself; the test sets it to the minute of each row.
  for (const [deliveryId, minute] of Object.entries({
    late: 20,
    early: 10,
    edge: 5,
    unlinked: 15,
    other: 15,
    "check-ok": 12,
    "check-failed": 13,
    last: 25,
  })) {
    await client.query("update github_events set received_at = $1 where delivery_id = $2", [
      at(minute).toISOString(),
      deliveryId,
    ]);
  }
  const read = {
    until: at(30),
    limit: 3,
    types: ["push", "check_suite"] as const,
    onlyConclusions: { types: ["check_suite"] as const, conclusions: ["failure"] },
  };
  const events = await listLinkedGithubEvents([PROJECT], { ...read, after: at(5) }, db);
  assert.deepEqual(
    events.map((event) => event.deliveryId),
    ["early", "check-failed", "late"],
  );
  assert.equal(events[0]?.projectId, PROJECT);
  assert.deepEqual(events[0]?.repository, {
    id: 4242,
    fullName: "acme/support-agent",
    defaultBranch: "main",
  });
  assert.equal(events[0]?.summary.headMessage, "Fix the router");
  // The next read starts after the last row of this one.
  const last = events.at(-1);
  assert.ok(last);
  const next = await listLinkedGithubEvents([PROJECT], { ...read, after: last.position }, db);
  assert.deepEqual(
    next.map((event) => event.deliveryId),
    ["last"],
  );
  assert.deepEqual(await listLinkedGithubEvents([], { ...read, after: at(0) }, db), []);
});
