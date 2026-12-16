import assert from "node:assert/strict";
import { test } from "node:test";
import { createDrizzleRunStore } from "../adapters/drizzle-run-store";
import { createDrizzleSecretStore } from "../adapters/drizzle-secret-store";
import { createDrizzleVersionStore } from "../adapters/drizzle-version-store";
import type { VersionOrigin } from "../domain/origin";
import { loadSandboxDetail } from "../page-model";
import {
  bundleInfo,
  CONFIG,
  createSandboxDb,
  IMAGE,
  OTHER_PROJECT_ID,
  PROJECT_ID,
} from "./support";

// A version whose push recorded no origin (a version made before the origin columns, or one that
// a simulated build pushed in process) takes it from the build that made it: the foreign key
// `sandbox_builds.sandbox_version_id`, in the same project. Never from its commit.
const COMMIT = "c".repeat(40);

async function setup() {
  const { db, client } = await createSandboxDb();
  const versions = createDrizzleVersionStore(db);
  const push = async (projectId: string, origin: VersionOrigin | null = null) => {
    const created = await versions.create(
      {
        projectId,
        apiKeyId: null,
        config: CONFIG,
        image: IMAGE,
        git: { commit: COMMIT, dirty: false },
        origin,
        bundle: bundleInfo(Buffer.from(`${projectId}${Math.random()}`)),
      },
      async () => ({ ok: true }),
    );
    assert.ok(created.ok);
    return created.version.id;
  };
  const agents = new Map<string, string>();
  const agent = async (projectId: string) => {
    const known = agents.get(projectId);
    if (known) return known;
    const { rows } = await client.query<{ id: string }>(
      `insert into code_agents (project_id, repository_id, folder, language, name, entry_point,
         framework, detected_at_sha, status)
       values ($1, 4242, 'agents/support', 'typescript', 'support', 'index.ts', 'none', $2, 'ready')
       returning id`,
      [projectId, COMMIT],
    );
    agents.set(projectId, rows[0]?.id as string);
    return rows[0]?.id as string;
  };
  const build = async (
    projectId: string,
    versionId: string,
    over: { pullRequest?: number | null; branch?: string | null; title?: string | null } = {},
  ) => {
    await client.query(
      `insert into sandbox_builds (project_id, code_agent_id, commit_sha, trigger, pull_request,
         branch, pull_request_title, state, sandbox_version_id)
       values ($1, $2, $3, 'pull_request', $4, $5, $6, 'ready', $7)`,
      [
        projectId,
        await agent(projectId),
        COMMIT,
        over.pullRequest === undefined ? 12 : over.pullRequest,
        over.branch ?? null,
        over.title ?? null,
        versionId,
      ],
    );
  };
  const page = (versionSource: boolean) =>
    loadSandboxDetail(PROJECT_ID, CONFIG.name, true, {
      configured: () => true,
      problems: () => [],
      choices: () => [],
      versions,
      runs: createDrizzleRunStore(db),
      secrets: createDrizzleSecretStore(db),
      versionSource: async () => versionSource,
    });
  return { versions, push, build, page };
}

test("a version with no origin of its own shows the pull request of the build that made it", async () => {
  const t = await setup();
  const built = await t.push(PROJECT_ID);
  await t.build(PROJECT_ID, built, { branch: "fix/x", title: "Fix X" });
  const old = await t.push(PROJECT_ID);
  // A build row from before the branch and title columns knows only its pull request.
  await t.build(PROJECT_ID, old);
  const alone = await t.push(PROJECT_ID);

  const origins = async () =>
    Object.fromEntries(
      (await t.versions.list(PROJECT_ID, 10)).map((version) => [version.id, version.origin]),
    );
  assert.deepEqual(await origins(), {
    [built]: { branch: "fix/x", pullRequest: 12, pullRequestTitle: "Fix X" },
    [old]: { branch: null, pullRequest: 12, pullRequestTitle: null },
    [alone]: null,
  });
  assert.deepEqual((await t.versions.get(PROJECT_ID, built))?.origin, {
    branch: "fix/x",
    pullRequest: 12,
    pullRequestTitle: "Fix X",
  });
});

test("the origin a push recorded wins over its build's", async () => {
  const t = await setup();
  const own = { branch: "main", pullRequest: null, pullRequestTitle: null };
  const pushed = await t.push(PROJECT_ID, own);
  await t.build(PROJECT_ID, pushed, { pullRequest: 99, branch: "other", title: "Other" });
  assert.deepEqual((await t.versions.get(PROJECT_ID, pushed))?.origin, own);
});

test("a build of another project never names a version, even with the same commit", async () => {
  const t = await setup();
  const mine = await t.push(PROJECT_ID);
  const theirs = await t.push(OTHER_PROJECT_ID);
  // A row of the other project that points at this project's version, and one at its own.
  await t.build(OTHER_PROJECT_ID, mine, { pullRequest: 7, branch: "leak", title: "Leak" });
  await t.build(OTHER_PROJECT_ID, theirs, { pullRequest: 8, branch: "theirs", title: "Theirs" });
  assert.equal((await t.versions.get(PROJECT_ID, mine))?.origin, null);
  assert.deepEqual(
    (await t.versions.list(PROJECT_ID, 10)).map((version) => version.origin),
    [null],
  );
  assert.deepEqual((await t.versions.get(OTHER_PROJECT_ID, theirs))?.origin?.pullRequest, 8);
});

test("the build's origin shows only with the version source switch on", async () => {
  const t = await setup();
  const built = await t.push(PROJECT_ID);
  await t.build(PROJECT_ID, built, { branch: "fix/x", title: "Fix X" });
  assert.deepEqual((await t.page(true))?.versions[0]?.origin, {
    branch: "fix/x",
    pullRequest: 12,
    pullRequestTitle: "Fix X",
  });
  assert.equal((await t.page(false))?.versions[0]?.origin, null);
});
