import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import * as platform from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import * as repositories from "./schema";
import { setCiKeyId } from "./setup/store";
import * as store from "./store";

type AnyFunction = (...args: unknown[]) => unknown;

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const SHA = "a".repeat(40);
const SANDBOX = "55555555-5555-4555-8555-555555555555";
// A real version: `sandbox_version_id` is a foreign key.
const VERSION = "44444444-4444-4444-8444-444444444444";

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;

const LINK = {
  projectId: PROJECT,
  repositoryId: 4242,
  fullName: "acme/support-agent",
  installationId: 77,
  defaultBranch: "main",
  linkedBy: "user_1",
};
const COMMIT = {
  projectId: PROJECT,
  repositoryId: 4242,
  sha: SHA,
  baseSha: "b".repeat(40),
  branch: "main",
  pullRequest: null,
  title: "Never refund an order twice",
  author: "octo",
  status: "queued" as const,
  reason: null,
};

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema: { ...platform, ...repositories } }) as unknown as ReturnType<
    typeof getDb
  >;
  await client.exec(`
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'Support', 'support'),
      ('${OTHER}', '${ORG}', 'Other', 'other');
    insert into sandboxes (id, project_id, name) values ('${SANDBOX}', '${PROJECT}', 'support');
    insert into sandbox_versions (id, project_id, sandbox_id, bundle_sha256, bundle_bytes, config)
      values ('${VERSION}', '${PROJECT}', '${SANDBOX}', '${"0".repeat(64)}', 1, '{}');
  `);
});
beforeEach(async () => {
  await client.exec("delete from project_repositories; delete from repository_commits");
});
after(async () => {
  await client.close();
});

test("a project links several repositories; linking one again updates it", async () => {
  await store.linkRepository(LINK, db);
  const [first] = await store.listRepositoryLinks(PROJECT, db);
  assert.equal(first.fullName, "acme/support-agent");
  assert.deepEqual(first.versionBranches, []);
  assert.equal(first.pullRequests, true);
  assert.equal(first.configPath, "ratel.yaml");

  await store.linkRepository(
    { ...LINK, repositoryId: 5151, fullName: "acme/tools", configPath: "agent/ratel.yaml" },
    db,
  );
  await store.linkRepository({ ...LINK, versionBranches: ["release/*"] }, db);
  const links = await store.listRepositoryLinks(PROJECT, db);
  assert.deepEqual(
    links.map((link) => [link.fullName, link.versionBranches, link.configPath]),
    [
      ["acme/support-agent", ["release/*"], "ratel.yaml"],
      ["acme/tools", [], "agent/ratel.yaml"],
    ],
  );

  await store.unlinkRepository(PROJECT, 4242, db);
  assert.deepEqual(
    (await store.listRepositoryLinks(PROJECT, db)).map((link) => link.repositoryId),
    [5151],
  );
});

test("every project that links a repository, with its organization", async () => {
  await store.linkRepository(LINK, db);
  await store.linkRepository({ ...LINK, projectId: OTHER, configPath: "agents/b/ratel.yaml" }, db);
  const links = await store.linksForRepository(4242, db);
  assert.deepEqual(
    links.map((link) => [link.projectId, link.organizationId, link.configPath]).sort(),
    [
      [OTHER, ORG, "agents/b/ratel.yaml"],
      [PROJECT, ORG, "ratel.yaml"],
    ].sort(),
  );
  assert.deepEqual(await store.linksForRepository(9999, db), []);
});

test("a new default branch on GitHub moves every link of that repository, once", async () => {
  await store.linkRepository(LINK, db);
  await store.linkRepository({ ...LINK, projectId: OTHER, configPath: "agents/b/ratel.yaml" }, db);
  await store.linkRepository({ ...LINK, repositoryId: 5151, fullName: "acme/tools" }, db);

  const moved = await store.setDefaultBranch(4242, "trunk", db);
  assert.deepEqual(moved.map((link) => link.projectId).sort(), [OTHER, PROJECT].sort());
  const branches = async (repositoryId: number) =>
    (await store.linksForRepository(repositoryId, db)).map((link) => link.defaultBranch);
  assert.deepEqual(await branches(4242), ["trunk", "trunk"]);
  assert.deepEqual(await branches(5151), ["main"]);

  // A redelivery changes nothing; a repository nobody links is no error.
  assert.deepEqual(await store.setDefaultBranch(4242, "trunk", db), []);
  assert.deepEqual(await store.setDefaultBranch(9999, "trunk", db), []);
});

test("a commit is recorded once; a pull request naming it later adds its number", async () => {
  const first = await store.recordCommit(COMMIT, db);
  assert.equal(first.created, true);

  const again = await store.recordCommit({ ...COMMIT, pullRequest: 12, branch: "fix/x" }, db);
  assert.equal(again.created, false);
  assert.equal(again.id, first.id);

  const [row] = await store.listCommits(PROJECT, 10, db);
  assert.equal(row.pullRequest, 12);
  assert.equal(row.branch, "main");
  assert.equal(row.status, "queued");
});

test("a commit moves on, and keeps the version it built", async () => {
  const { id } = await store.recordCommit(COMMIT, db);
  const version = VERSION;
  await store.markCommit(id, { status: "ready", sandboxVersionId: version }, db);
  const [row] = await store.listCommits(PROJECT, 10, db);
  assert.equal(row.status, "ready");
  assert.equal(row.sandboxVersionId, version);

  // A redelivery never moves a commit back to queued.
  await store.recordCommit(COMMIT, db);
  assert.equal((await store.listCommits(PROJECT, 10, db))[0].status, "ready");
});

test("the newest commits come first, per project", async () => {
  await store.recordCommit(COMMIT, db);
  await store.recordCommit({ ...COMMIT, sha: "c".repeat(40), title: "Second" }, db);
  // Two inserts can share a timestamp: give them their own.
  await client.exec(
    `update repository_commits set received_at = now() + interval '1 second' where title = 'Second'`,
  );
  await store.recordCommit({ ...COMMIT, projectId: OTHER, sha: "d".repeat(40) }, db);
  const rows = await store.listCommits(PROJECT, 10, db);
  assert.deepEqual(
    rows.map((row) => row.title),
    ["Second", "Never refund an order twice"],
  );
  assert.equal((await store.listCommits(PROJECT, 1, db)).length, 1);
});

test("a pushed commit carries its version and diff, and takes over a row the webhook made", async () => {
  const version = VERSION;
  const webhook = await store.recordCommit(COMMIT, db);
  const pushed = await store.recordPushedCommit(
    {
      ...COMMIT,
      pullRequest: 12,
      sandboxVersionId: version,
      diff: "diff --git a/x b/x\n",
      diffTruncated: false,
    },
    db,
  );
  assert.equal(pushed.id, webhook.id);
  const [row] = await store.listCommits(PROJECT, 10, db);
  assert.deepEqual(
    [row.source, row.status, row.sandboxVersionId, row.diff, row.pullRequest],
    ["push", "building", version, "diff --git a/x b/x\n", 12],
  );

  const fresh = await store.recordPushedCommit(
    {
      ...COMMIT,
      sha: "e".repeat(40),
      sandboxVersionId: version,
      diff: null,
      diffTruncated: true,
    },
    db,
  );
  const second = (await store.listCommits(PROJECT, 10, db)).find((r) => r.id === fresh.id);
  assert.deepEqual([second?.source, second?.diff, second?.diffTruncated], ["push", null, true]);
});

test("a delivery id is claimed once, and a released one can be claimed again", async () => {
  assert.equal(await store.claimDelivery("delivery-1", "push", db), true);
  assert.equal(await store.claimDelivery("delivery-1", "push", db), false);
  await store.releaseDelivery("delivery-1", db);
  assert.equal(await store.claimDelivery("delivery-1", "push", db), true);
});

test("unlinking a repository, or losing its installation, revokes its CI key", async () => {
  const keyIds: string[] = [];
  for (const [index, repositoryId] of [4242, 5151, 6161].entries()) {
    await store.linkRepository({ ...LINK, repositoryId, fullName: `acme/r${index}` }, db);
    const [key] = (
      await client.query<{ id: string }>(
        `insert into api_keys (project_id, key_hash, key_prefix) values ('${PROJECT}', 'h${index}', 'rtl_${index}') returning id`,
      )
    ).rows;
    keyIds.push(key?.id as string);
    await client.exec(
      `update project_repositories set ci_api_key_id = '${key?.id}' where repository_id = ${repositoryId}`,
    );
  }
  const revoked = async () =>
    (
      await client.query<{ id: string }>(
        "select id from api_keys where revoked_at is not null order by key_prefix",
      )
    ).rows.map((r) => r.id);

  await store.unlinkRepository(PROJECT, 4242, db);
  assert.deepEqual(await revoked(), [keyIds[0]]);
  await store.unlinkInstallationRepositories(77, [5151], db);
  assert.deepEqual(await revoked(), [keyIds[0], keyIds[1]]);
  await store.revokeInstallation(77, db);
  assert.deepEqual(await revoked(), keyIds);
});

test("a CI key setup that lands inside an unlink leaves no live key that no link names", async () => {
  await store.linkRepository(LINK, db);
  const key = async (hash: string) =>
    (
      await client.query<{ id: string }>(
        `insert into api_keys (project_id, key_hash, key_prefix) values ('${PROJECT}', '${hash}', 'rtl_${hash}') returning id`,
      )
    ).rows[0]?.id as string;
  const oldKey = await key("race-old");
  const newKey = await key("race-new");
  await setCiKeyId(PROJECT, 4242, oldKey, null, db);

  // The setup moves the link to its new key between the unlink's two writes. Inside a
  // transaction it runs on that connection: PGlite has one, and Postgres would make it wait for
  // the row lock and then run it after the delete, with the same result.
  let writes = 0;
  let moved: boolean | null = null;
  const interleave = <T extends object>(target: T, connection: object = target): T =>
    new Proxy(target, {
      get(object, property, receiver) {
        const value = Reflect.get(object, property, receiver) as AnyFunction;
        if (property === "transaction")
          return (run: (tx: unknown) => Promise<unknown>) =>
            value.call(object, (tx: object) => run(interleave(tx, tx)));
        if (property !== "update" && property !== "delete") return value;
        return (...args: unknown[]) => {
          writes += 1;
          const builder = value.apply(object, args) as object;
          if (writes !== 2) return builder;
          return afterSetup(builder, async () => {
            moved = await setCiKeyId(
              PROJECT,
              4242,
              newKey,
              oldKey,
              connection as Parameters<typeof setCiKeyId>[4],
            );
          });
        };
      },
    });
  await store.unlinkRepository(PROJECT, 4242, interleave(db));

  const live = (
    await client.query<{ id: string }>("select id from api_keys where revoked_at is null")
  ).rows.map((row) => row.id);
  assert.equal(writes >= 2, true);
  assert.deepEqual(await store.listRepositoryLinks(PROJECT, db), []);
  assert.ok(!live.includes(oldKey), "the old key is revoked");
  assert.ok(!moved || !live.includes(newKey), "a key the setup stored is revoked with the link");
});

/** A drizzle builder that runs `first` before it runs its own statement. */
function afterSetup<T extends object>(builder: T, first: () => Promise<void>): T {
  return new Proxy(builder, {
    get(object, property, receiver) {
      const value = Reflect.get(object, property, receiver) as AnyFunction;
      if (property === "then")
        return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
          first()
            .then(() => value.call(object, resolve, reject))
            .catch(reject);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const next = value.apply(object, args) as object;
        return next === object ? receiver : afterSetup(next, first);
      };
    },
  });
}
