import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as platform from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { listReleases } from "./store";

/** A project of its own per test: the test process's ClickHouse keeps the earlier tests' traces. */
let PROJECT = "11111111-1111-4111-8111-111111111111";
let projects = 0;
const ORG = "22222222-2222-4222-8222-222222222222";
const REPO = 4242;
const NOW = new Date("2026-12-11T12:00:00Z");
const DAY = 24 * 60 * 60_000;

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;

async function trace(
  release: string | null,
  daysAgo: number,
  opts: {
    error?: boolean;
    cost?: number;
    commit?: { sha: string; confidence: number; ref?: string };
  } = {},
): Promise<void> {
  const traceId = randomUUID().replaceAll("-", "");
  const startedAt = new Date(NOW.getTime() - daysAgo * DAY);
  await seedTraceSummaries([
    {
      projectId: PROJECT,
      traceId,
      startedAt,
      durationMs: 1,
      hasError: opts.error ?? false,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: String(opts.cost ?? 0),
      spansMaxReceivedAt: startedAt,
      properties: release ? { release } : {},
    },
  ]);
  if (opts.commit) {
    await client.query(
      `insert into trace_commits (project_id, trace_id, sha, source, confidence, repository_id, ref)
       values ($1, $2, $3, 'release_tag', $4, $5, $6)`,
      [PROJECT, traceId, opts.commit.sha, opts.commit.confidence, REPO, opts.commit.ref ?? null],
    );
  }
}

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema: platform }) as unknown as ReturnType<typeof getDb>;
  await client.query(`insert into organizations (id, name, slug) values ($1, 'Acme', 'acme')`, [
    ORG,
  ]);
});
beforeEach(async () => {
  projects += 1;
  PROJECT = `11111111-1111-4111-8111-${String(projects).padStart(12, "0")}`;
  await client.query(
    `insert into projects (id, organization_id, name, slug) values ($1, $2, 'Support', $3)`,
    [PROJECT, ORG, `support-${projects}`],
  );
  await client.query(
    `insert into project_repositories (project_id, repository_id, full_name, installation_id, default_branch, linked_by)
     values ($1, $2, 'beluga-labs/beluga', 77, 'main', 'user_ana')`,
    [PROJECT, REPO],
  );
});
after(async () => {
  await client.close();
});

test("each release with its first trace, its traces, errors and cost, and its best commit", async () => {
  await trace("3.10.1", 6, { cost: 0.5 });
  await trace("3.10.1", 5, {
    error: true,
    cost: 0.5,
    commit: { sha: "a".repeat(40), confidence: 0.85 },
  });
  await trace("3.11.0", 3, { commit: { sha: "b".repeat(40), confidence: 0.7 } });
  await trace("3.11.0", 2, {
    error: true,
    commit: { sha: "c".repeat(40), confidence: 0.95, ref: "v3.11.0-mac" },
  });
  await trace(null, 1);

  const rows = await listReleases(PROJECT, { now: NOW }, db);

  assert.deepEqual(
    rows.map(({ release, traces, errors, costUsd, firstSeenAt }) => ({
      release,
      traces,
      errors,
      costUsd,
      firstSeenAt,
    })),
    [
      {
        release: "3.11.0",
        traces: 2,
        errors: 1,
        costUsd: 0,
        firstSeenAt: new Date(NOW.getTime() - 3 * DAY).toISOString(),
      },
      {
        release: "3.10.1",
        traces: 2,
        errors: 1,
        costUsd: 1,
        firstSeenAt: new Date(NOW.getTime() - 6 * DAY).toISOString(),
      },
    ],
  );
  assert.deepEqual(rows[0]?.commit, {
    sha: "c".repeat(40),
    ref: "v3.11.0-mac",
    source: "release_tag",
    repository: "beluga-labs/beluga",
  });
  assert.equal(rows[1]?.commit?.sha, "a".repeat(40));
});

test("traces older than the window are not read", async () => {
  await trace("1.0.0", 120);
  assert.deepEqual(await listReleases(PROJECT, { now: NOW, days: 90 }, db), []);
});

test("a project with no release property has no releases", async () => {
  await trace(null, 1);
  assert.deepEqual(await listReleases(PROJECT, { now: NOW }, db), []);
});
