import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { createSandboxDb, PROJECT_ID } from "@/lib/views/sandboxes/tests/support";
import { createDrizzleCodeAgentStore } from "../code-agents/adapters/drizzle-store";
import { createDrizzleBuildStore } from "./adapters/drizzle";
import type { NewBuild } from "./build-ports";
import { listPendingSandboxBuilds } from "./pending";

/** The pending builds that the sandbox list shows as "creating" rows, on PGlite. */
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
async function versionOf(buildId: string, status: string) {
  const { rows: sandboxes } = await t.client.query(
    "insert into sandboxes (project_id, name) values ($1, $2) returning id",
    [PROJECT_ID, `sandbox-${buildId.slice(0, 8)}`],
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

async function setState(buildId: string, state: string, over: Record<string, unknown> = {}) {
  const sets = Object.keys(over).map((key, i) => `${key} = $${i + 3}`);
  await t.client.query(
    `update sandbox_builds set ${["state = $2", ...sets].join(", ")} where id = $1`,
    [buildId, state, ...Object.values(over)],
  );
}

test("each state of a newest build that is not ready is one pending entry with its agent and repository", async () => {
  const waiting = await build(t.support, { state: "waiting_for_traces" });
  const queued = await build(t.billing);
  const pending = await listPendingSandboxBuilds(PROJECT_ID, t.db, { traceCount: async () => 7 });
  assert.deepEqual(
    pending.map(({ startedAt, ...entry }) => {
      assert.ok(startedAt);
      return entry;
    }),
    [
      {
        buildId: queued.id,
        codeAgentId: t.billing,
        name: "billing",
        repository: "acme/agents",
        state: "queued",
        reason: null,
        reasonText: null,
        tracesNeeded: null,
      },
      {
        buildId: waiting.id,
        codeAgentId: t.support,
        name: "support",
        repository: "acme/agents",
        state: "waiting_for_traces",
        reason: null,
        reasonText:
          "The build starts when 20 traces of this agent arrived: 7 so far, 13 more needed.",
        tracesNeeded: 13,
      },
    ],
  );

  const started = new Date("2026-11-30T09:05:00Z");
  await setState(queued.id, "building", { phase: "builder", started_at: started });
  await setState(waiting.id, "failed", { reason: "daily_budget" });
  const later = await listPendingSandboxBuilds(PROJECT_ID, t.db, { traceCount: async () => 7 });
  assert.deepEqual(
    later.map((entry) => [entry.name, entry.state, entry.reason]),
    [
      ["billing", "building", null],
      ["support", "failed", "daily_budget"],
    ],
  );
  assert.equal(later[0]?.startedAt, started.toISOString());
  assert.match(later[1]?.reasonText ?? "", /budget for today/);
});

test("no entry for an agent with a ready sandbox, also while a newer build runs", async () => {
  const ready = await build(t.support);
  await versionOf(ready.id, "ready");
  await setState(ready.id, "ready");
  assert.deepEqual(await listPendingSandboxBuilds(PROJECT_ID, t.db), []);
  await build(t.support);
  assert.deepEqual(await listPendingSandboxBuilds(PROJECT_ID, t.db), []);
});

test("a ready build whose version was taken out of use is no ready sandbox; only the newest build counts", async () => {
  const withdrawn = await build(t.support);
  await versionOf(withdrawn.id, "failed");
  await setState(withdrawn.id, "ready");
  const failed = await build(t.support);
  await setState(failed.id, "failed", { reason: "builder_failed" });
  const pending = await listPendingSandboxBuilds(PROJECT_ID, t.db);
  assert.deepEqual(
    pending.map((entry) => [entry.buildId, entry.state]),
    [[failed.id, "failed"]],
  );
});

test("a build of another project is not listed", async () => {
  await build(t.support);
  assert.deepEqual(
    await listPendingSandboxBuilds("33333333-3333-4333-8333-333333333333", t.db),
    [],
  );
});
