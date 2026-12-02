import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { createSandboxDb, PROJECT_ID } from "@/lib/views/sandboxes/tests/support";
import { createDrizzleCodeAgentStore } from "../code-agents/adapters/drizzle-store";
import { createDrizzleBuildStore } from "./adapters/drizzle";
import { getSandboxBuild } from "./build-page";
import type { NewBuild } from "./build-ports";

/** The one build that the build page shows, on PGlite. */
const SHA = "e".repeat(40);
const NOW = new Date("2026-11-30T09:00:00Z");

let t: {
  // biome-ignore lint/suspicious/noExplicitAny: a test writes the rows as they are
  client: any;
  // biome-ignore lint/suspicious/noExplicitAny: PGlite stands in for the Postgres client
  db: any;
  support: string;
  billing: string;
};

beforeEach(async () => {
  const { client, db } = await createSandboxDb();
  await client.query(
    `insert into project_repositories (project_id, repository_id, full_name, default_branch, linked_by) values ($1, 4242, 'acme/agents', 'main', 'user_1')`,
    [PROJECT_ID],
  );
  await createDrizzleCodeAgentStore(db).save(
    { projectId: PROJECT_ID, repositoryId: 4242, sha: SHA, now: NOW },
    ["support", "billing"].map((name) => ({
      folder: `agents/${name}`,
      language: "typescript" as const,
      status: "detected" as const,
      manual: {},
      fields: {
        name,
        entryPoint: "src/agent.ts",
        framework: "anthropic-sdk",
        model: null,
        prompts: [],
        tools: [],
        dockerfilePath: null,
        configPath: null,
      },
    })),
  );
  const { rows } = await client.query<{ id: string; name: string }>(
    "select id, name from code_agents",
  );
  const id = (name: string) => rows.find((row) => row.name === name)?.id ?? "";
  t = { client, db, support: id("support"), billing: id("billing") };
});

function build(codeAgentId: string, over: Partial<NewBuild> = {}) {
  return createDrizzleBuildStore(t.db).create({
    projectId: PROJECT_ID,
    codeAgentId,
    commitSha: SHA,
    trigger: "manual",
    pullRequest: null,
    state: "queued",
    reason: null,
    ...over,
  });
}

/** A sandbox version of this status, linked to the build. */
async function versionOf(buildId: string, status: string, name: string) {
  const { rows: sandboxes } = await t.client.query(
    "insert into sandboxes (project_id, name) values ($1, $2) returning id",
    [PROJECT_ID, name],
  );
  const { rows } = await t.client.query(
    `insert into sandbox_versions (project_id, sandbox_id, config, bundle_sha256, bundle_bytes, status)
     values ($1, $2, '{"name":"x"}', 'sha', 1, $3) returning id`,
    [PROJECT_ID, sandboxes[0].id, status],
  );
  await t.client.query("update sandbox_builds set sandbox_version_id = $1 where id = $2", [
    rows[0].id,
    buildId,
  ]);
}

const deps = { traceCount: async () => 12 };
const READER = "user_bo";

test("a queued build: the agent, the repository, not started, no sandbox", async () => {
  const queued = await build(t.support);
  const page = await getSandboxBuild(PROJECT_ID, queued.id, READER, t.db, deps);
  assert.equal(page?.name, "support");
  assert.equal(page?.repository, "acme/agents");
  assert.equal(page?.state, "queued");
  assert.equal(page?.started, false);
  assert.equal(page?.sandboxName, null);
  assert.equal(page?.notify, null);
});

test("a waiting build says how many traces are still needed", async () => {
  const waiting = await build(t.support, { state: "waiting_for_traces" });
  const page = await getSandboxBuild(PROJECT_ID, waiting.id, READER, t.db, deps);
  assert.equal(page?.tracesNeeded, 8);
  assert.match(page?.reasonText ?? "", /trace/);
});

test("a ready build names its sandbox; a failed one keeps its reason and its log", async () => {
  const ready = await build(t.support, { state: "ready" });
  await versionOf(ready.id, "ready", "support-sim");
  assert.equal(
    (await getSandboxBuild(PROJECT_ID, ready.id, READER, t.db, deps))?.sandboxName,
    "support-sim",
  );

  const failed = await build(t.billing, { state: "failed", reason: "builder_failed" });
  await t.client.query("update sandbox_builds set log = 'boom', started_at = now() where id = $1", [
    failed.id,
  ]);
  const page = await getSandboxBuild(PROJECT_ID, failed.id, READER, t.db, deps);
  assert.equal(page?.reason, "builder_failed");
  assert.equal(page?.started, true);
  assert.equal(page?.log, "boom");
});

test("the notify choice and its error are on the page", async () => {
  const queued = await build(t.support, { notify: { kind: "channel", channelId: "C0123456" } });
  await t.client.query("update sandbox_builds set notify_error = 'not_found' where id = $1", [
    queued.id,
  ]);
  const page = await getSandboxBuild(PROJECT_ID, queued.id, READER, t.db, deps);
  assert.deepEqual(page?.notify, { kind: "channel", channelId: "C0123456" });
  assert.equal(page?.notifyError, "not_found");
});

test("another project's build or a malformed id is not found", async () => {
  const queued = await build(t.support);
  assert.equal(
    await getSandboxBuild("00000000-0000-4000-8000-00000000dead", queued.id, READER, t.db, deps),
    null,
  );
  assert.equal(await getSandboxBuild(PROJECT_ID, "not-a-uuid", READER, t.db, deps), null);
});

test("another person's DM shows as not the reader's, without their id", async () => {
  const queued = await build(t.support, { notify: { kind: "dm", userId: "user_ana" } });
  assert.deepEqual((await getSandboxBuild(PROJECT_ID, queued.id, "user_ana", t.db, deps))?.notify, {
    kind: "dm",
    mine: true,
  });
  const other = await getSandboxBuild(PROJECT_ID, queued.id, READER, t.db, deps);
  assert.deepEqual(other?.notify, { kind: "dm", mine: false });
  assert.doesNotMatch(JSON.stringify(other), /user_ana/);
});
