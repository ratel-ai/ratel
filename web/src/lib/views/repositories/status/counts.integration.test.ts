import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { seedSpans, seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as platform from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { repositoryStatusCounts } from "./counts";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const REPO = 4242;
const NOW = new Date("2026-12-11T12:00:00Z");
const HOUR = 60 * 60_000;

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;

/** A trace summary of the agent keys, with its commit and, given a version, a root and a child span. */
async function trace(
  agents: string[],
  hoursAgo: number,
  commit?: string,
  version?: { root: string; child: string },
): Promise<void> {
  const traceId = randomUUID().replaceAll("-", "");
  const startedAt = new Date(NOW.getTime() - hoursAgo * HOUR);
  await seedTraceSummaries([
    {
      projectId: PROJECT,
      traceId,
      startedAt,
      durationMs: 1,
      hasError: false,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: "0",
      agents,
      spansMaxReceivedAt: startedAt,
    },
  ]);
  if (version) {
    const root = randomUUID().replaceAll("-", "").slice(0, 16);
    await seedSpans(
      (
        [
          [null, version.root],
          [root, version.child],
        ] as const
      ).map(([parent, value]) => {
        // The child starts first: the root's version still wins.
        const at = new Date(startedAt.getTime() + (parent ? -1 : 1));
        return {
          id: randomUUID(),
          projectId: PROJECT,
          traceId,
          spanId: parent ? randomUUID().replaceAll("-", "").slice(0, 16) : root,
          parentSpanId: parent,
          name: "work",
          kind: 1,
          spanClass: "other",
          startedAt: at,
          endedAt: at,
          durationMs: 1,
          statusCode: 0,
          attributes: { "service.version": value },
        };
      }),
    );
  }
  if (commit) {
    await client.query(
      `insert into trace_commits (project_id, trace_id, sha, source, confidence, repository_id)
       values ($1, $2, $3, $4, 1, $5)`,
      [PROJECT, traceId, "a".repeat(40), commit, REPO],
    );
  }
}

async function event(type: string, repositoryId: number, hoursAgo: number): Promise<void> {
  await client.query(
    `insert into github_events (project_id, repository_id, delivery_id, type, occurred_at)
     values ($1, $2, $3, $4, $5)`,
    [PROJECT, repositoryId, randomUUID(), type, new Date(NOW.getTime() - hoursAgo * HOUR)],
  );
}

const counts = (agentKeys: string[]) =>
  repositoryStatusCounts({ projectId: PROJECT, repositoryId: REPO, agentKeys, now: NOW }, db);

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema: platform }) as unknown as ReturnType<typeof getDb>;
  await client.exec(
    `insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agents', 'agents');`,
  );
});

after(async () => {
  await client.close();
});

test("an empty project counts nothing", async () => {
  assert.deepEqual(await counts(["support-bot"]), {
    traces: 0,
    capped: false,
    withCommit: {},
    uncommitted: null,
    lastEvent: null,
    evals: 0,
    latestCheck: null,
  });
});

test("the traces of 7 days of the linked keys, with their commits by source", async () => {
  await trace(["support-bot"], 1, "attribute");
  await trace(["support-bot", "router"], 2, "inferred");
  await trace(["support-bot"], 3);
  await trace(["router"], 4, "attribute");
  await trace(["other"], 5, "attribute");
  await trace(["support-bot"], 8 * 24, "attribute");
  const one = await counts(["support-bot"]);
  assert.equal(one.traces, 3, "an older trace and other keys' traces are not counted");
  assert.deepEqual(one.withCommit, { attribute: 1, inferred: 1 });
  assert.equal(one.capped, false);
  const two = await counts(["support-bot", "router", "router"]);
  assert.equal(two.traces, 4, "a trace of two linked keys counts once");
  assert.deepEqual(two.withCommit, { attribute: 2, inferred: 1 });
  assert.deepEqual((await counts([])).traces, 0);
  assert.deepEqual(one.uncommitted, { version: null }, "a trace with no commit and no version");
});

test("the version the newest trace with no commit sends, from its root span", async () => {
  await trace(["desktop"], 6, undefined, { root: "1.4.2", child: "9.9.9" });
  await trace(["desktop"], 5, "release_tag", { root: "1.4.3", child: "1.4.3" });
  await trace(["desktop"], 7, undefined, { root: "1.4.1", child: "1.4.1" });
  const read = await counts(["desktop"]);
  assert.deepEqual(read.uncommitted, { version: "1.4.2" });
  assert.deepEqual(read.withCommit, { release_tag: 1 });
  await trace(["shipped"], 1, "attribute");
  assert.equal((await counts(["shipped"])).uncommitted, null, "every trace has a commit");
});

test("the newest GitHub event of this repository", async () => {
  await event("push", REPO, 30);
  await event("pull_request", REPO, 2);
  await event("push", 9999, 1);
  assert.deepEqual((await counts([])).lastEvent, {
    type: "pull_request",
    at: new Date(NOW.getTime() - 2 * HOUR).toISOString(),
  });
});

test("evals and the newest pull request check of this repository", async () => {
  await client.query(
    `insert into eval_definitions (project_id, name, created_by) values ($1, 'refunds', 'u')`,
    [PROJECT],
  );
  const check = (repositoryId: number, pullRequest: number, state: string, at: Date) =>
    client.query(
      `insert into pull_request_checks (project_id, repository_id, pull_request, head_sha, base_sha, state, reason, created_at)
       values ($1, $2, $3, $4, $4, $5, $6, $7)`,
      [
        PROJECT,
        repositoryId,
        pullRequest,
        "b".repeat(40),
        state,
        state === "failed" ? "no run started" : null,
        at,
      ],
    );
  await check(REPO, 11, "done", new Date(NOW.getTime() - 5 * HOUR));
  await check(REPO, 12, "failed", new Date(NOW.getTime() - HOUR));
  await check(9999, 13, "done", NOW);
  const read = await counts([]);
  assert.equal(read.evals, 1);
  assert.deepEqual(read.latestCheck, {
    pullRequest: 12,
    headSha: "b".repeat(40),
    state: "failed",
    reason: "no run started",
  });
});
