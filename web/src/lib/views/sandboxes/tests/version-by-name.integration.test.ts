import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { createDrizzleRetentionStore } from "../adapters/drizzle-retention-store";
import { createDrizzleDeclaredSecrets } from "../adapters/drizzle-secret-store";
import { createDrizzleVersionStore } from "../adapters/drizzle-version-store";
import type { VersionOrigin } from "../domain/origin";
import { sandboxVersions } from "../schema";
import {
  bundleInfo,
  CONFIG,
  createSandboxDb,
  IMAGE,
  OTHER_PROJECT_ID,
  PROJECT_ID,
} from "./support";

// A run by name takes the newest ready version of the default branch, never code that is not merged
// (RTL-847), on the real columns, links, commits and builds.
const REPOSITORY = 4242;
const NAME = CONFIG.name;
const origin = (branch: string | null, pullRequest: number | null = null): VersionOrigin => ({
  branch,
  pullRequest,
  pullRequestTitle: null,
});

async function setup() {
  const { db, client } = await createSandboxDb();
  const versions = createDrizzleVersionStore(db);
  let n = 0;
  const link = (projectId: string, defaultBranch: string, repositoryId = REPOSITORY) =>
    client.query(
      `insert into project_repositories (project_id, repository_id, full_name, default_branch, linked_by)
       values ($1, $2, 'acme/agents', $3, 'ana')
       on conflict (project_id, provider, repository_id) do update set default_branch = $3`,
      [projectId, repositoryId, defaultBranch],
    );
  /** A ready version, a minute after the last one, with the row of its commit. */
  const push = async (
    from: VersionOrigin | null,
    name = NAME,
    projectId = PROJECT_ID,
    apiKeyId: string | null = null,
  ) => {
    n += 1;
    const commit = String(n).padStart(40, "0");
    const created = await versions.create(
      {
        projectId,
        apiKeyId,
        config: { ...CONFIG, name },
        image: IMAGE,
        git: { commit, dirty: false },
        origin: from,
        bundle: bundleInfo(Buffer.from(`bundle ${n}`)),
      },
      async () => ({ ok: true }),
    );
    assert.ok(created.ok);
    const { id } = created.version;
    const createdAt = new Date(Date.UTC(2026, 0, 1, 0, n));
    await db
      .update(sandboxVersions)
      .set({ status: "ready", createdAt, imageRef: `rv-${id}` })
      .where(eq(sandboxVersions.id, id));
    await client.query(
      `insert into repository_commits (project_id, repository_id, sha, branch, title, status)
       values ($1, $2, $3, $4, '', 'building')`,
      [projectId, REPOSITORY, commit, from?.branch ?? "main"],
    );
    return id;
  };
  const byName = async (name = NAME) => (await versions.newestReady(PROJECT_ID, name))?.id ?? null;
  const onlyById = async (id: string) => (await versions.get(PROJECT_ID, id))?.onlyById;
  return { db, client, versions, link, push, byName, onlyById };
}

test("a run by name takes the default branch, not a newer pull request or another branch", async () => {
  const t = await setup();
  await t.link(PROJECT_ID, "trunk");
  // The same repository id in another project says nothing about this one.
  await t.link(OTHER_PROJECT_ID, "feat/x");
  const trunk = await t.push(origin("trunk"));
  const pullRequest = await t.push(origin("fix/refund", 12));
  const branch = await t.push(origin("feat/x"));
  const fromTrunk = await t.push(origin("trunk", 13));
  assert.equal(await t.byName(), trunk);
  assert.deepEqual(await Promise.all([trunk, pullRequest, branch, fromTrunk].map(t.onlyById)), [
    false,
    true,
    true,
    true,
  ]);
  // The merge makes no change to the version of the pull request: the push to trunk makes its own.
  const merged = await t.push(origin("trunk"));
  assert.equal(await t.byName(), merged);
  assert.equal(await t.onlyById(pullRequest), true);
});

test("a push with no branch, and a branch of a repository that is not linked, run by name", async () => {
  const t = await setup();
  const noBranch = await t.push(null);
  assert.equal(await t.byName(), noBranch);
  // Without a link, Ratel does not know the default branch.
  const unknown = await t.push(origin("develop"));
  assert.equal(await t.byName(), unknown);
  await t.push(origin("fix/refund", 12));
  assert.equal(await t.byName(), unknown, "a pull request never runs by name");
  await t.link(PROJECT_ID, "main");
  assert.equal(await t.byName(), noBranch);
});

test("a branch whose commit has no row is compared with each linked repository of the project", async () => {
  const t = await setup();
  await t.link(PROJECT_ID, "main");
  const main = await t.push(origin("main"));
  const branch = await t.push(origin("feat/x"));
  // `recordPush` keeps no row of a push with uncommitted changes.
  await t.client.query("delete from repository_commits");
  assert.equal(await t.byName(), main);
  assert.equal(await t.onlyById(branch), true);
});

test("a push with the key of a build that did not end yet keeps the pull request of the build", async () => {
  const t = await setup();
  const main = await t.push(null);
  const key = "77777777-7777-4777-8777-777777777777";
  await t.client.query(
    `with agent as (insert into code_agents (project_id, repository_id, folder, language, name,
         entry_point, framework, detected_at_sha, status)
       values ($1, $2, '', 'python', 'a', 'a.py', 'none', $3, 'detected') returning id)
     insert into sandbox_builds (project_id, code_agent_id, commit_sha, trigger, pull_request, state,
       build_key_id)
     select $1, id, $3, 'pull_request', 12, 'building', $4 from agent`,
    [PROJECT_ID, REPOSITORY, "0".repeat(40), key],
  );
  const pushed = await t.push(null, NAME, PROJECT_ID, key);
  assert.equal(await t.byName(), main);
  assert.equal((await t.versions.get(PROJECT_ID, pushed))?.origin?.pullRequest, 12);
  // Another key, and the same key in another project, name no build.
  const other = await t.push(null, NAME, PROJECT_ID, "88888888-8888-4888-8888-888888888888");
  assert.equal(await t.byName(), other);
  const elsewhere = await t.push(null, NAME, OTHER_PROJECT_ID, key);
  assert.equal((await t.versions.get(OTHER_PROJECT_ID, elsewhere))?.origin, null);
});

test("the links of another project never change the secrets that a sandbox declares", async () => {
  const t = await setup();
  await t.link(PROJECT_ID, "main");
  await t.link(OTHER_PROJECT_ID, "develop");
  const secret = async (id: string, name: string) =>
    t.db
      .update(sandboxVersions)
      .set({ config: { ...CONFIG, secrets: [name] } })
      .where(eq(sandboxVersions.id, id));
  await secret(await t.push(origin("main")), "MAIN_KEY");
  await secret(await t.push(origin("develop")), "NEW_KEY");
  await t.client.query("delete from repository_commits");
  assert.deepEqual(await createDrizzleDeclaredSecrets(t.db)(PROJECT_ID, NAME), [
    "MAIN_KEY",
    "NEW_KEY",
  ]);
});

test("a version that a build made takes the pull request and the branch of its build", async () => {
  const t = await setup();
  await t.link(PROJECT_ID, "main");
  const { rows } = await t.client.query<{ id: string }>(
    `insert into code_agents (project_id, repository_id, folder, language, name, entry_point,
       framework, detected_at_sha, status)
     values ($1, $2, '', 'python', 'a', 'a.py', 'none', $3, 'detected') returning id`,
    [PROJECT_ID, REPOSITORY, "0".repeat(40)],
  );
  const built = async (branch: string | null, pullRequest: number | null) => {
    const id = await t.push(null);
    const version = await t.versions.get(PROJECT_ID, id);
    await t.client.query(
      `insert into sandbox_builds (project_id, code_agent_id, commit_sha, trigger, pull_request,
         branch, state, sandbox_version_id)
       values ($1, $2, $3, 'push', $4, $5, 'ready', $6)`,
      [PROJECT_ID, rows[0]?.id, version?.git?.commit, pullRequest, branch, id],
    );
    return id;
  };
  const main = await built("main", null);
  await built("fix/refund", 12);
  await built(null, 13);
  await built("feat/x", null);
  assert.equal(await t.byName(), main);
});

test("the list gives the version that runs by name when newer pull requests hide it", async () => {
  const t = await setup();
  const main = await t.push(origin("main"));
  await t.push(origin("a", 1));
  const newest = [await t.push(origin("b", 2)), await t.push(origin("c", 3))].reverse();
  const listed = await t.versions.list(PROJECT_ID, 2, { newestReadyOfEach: true });
  assert.deepEqual(
    listed.map(({ id }) => id),
    [...newest, main],
  );
  const only = await t.push(origin("d", 4), "only-pull-requests");
  const all = await t.versions.list(PROJECT_ID, 1, { newestReadyOfEach: true });
  assert.deepEqual(
    all.map(({ id }) => id),
    [only, main],
  );
  assert.equal(await t.byName("only-pull-requests"), null);
});

test("the snapshot sweep reads which versions run only by their id", async () => {
  const t = await setup();
  const main = await t.push(origin("main"));
  const pullRequest = await t.push(origin("a", 1));
  const crowded = await createDrizzleRetentionStore(t.db).listCrowded(1, 10);
  assert.deepEqual(
    new Map(crowded.map((one) => [one.id, one.onlyById])),
    new Map([
      [main, false],
      [pullRequest, true],
    ]),
  );
});
