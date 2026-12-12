import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { generateApiKey, hashApiKey } from "@/lib/platform/api-keys";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { findActiveApiKeyByHash } from "@/lib/platform/projects/queries";
import { apiKeys, projects } from "@/lib/platform/projects/schema";
import { type BootstrapKeyDb, bootstrapApiKey, bootstrapKeyProblem } from "./bootstrap";

const ORG = "00000000-0000-4000-8000-000000000001";
const OTHER_ORG = "00000000-0000-4000-8000-000000000002";

async function db() {
  return drizzle(await createMigratedPGlite());
}

function quietLog() {
  const lines: string[] = [];
  return { lines, info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m) };
}

describe("bootstrapApiKey", () => {
  it("does nothing when unset", async () => {
    const d = await db();
    const log = quietLog();
    assert.equal(
      await bootstrapApiKey(d as unknown as BootstrapKeyDb, ORG, undefined, log),
      "unset",
    );
    assert.equal((await d.select().from(projects)).length, 0);
    assert.deepEqual(log.lines, []);
  });

  it("makes a Default project and the key once; a restart changes nothing", async () => {
    const d = await db();
    const key = generateApiKey().plaintext;
    const log = quietLog();
    const run = () => bootstrapApiKey(d as unknown as BootstrapKeyDb, ORG, key, log);
    assert.equal(await run(), "created");
    assert.equal(await run(), "exists");
    assert.equal(await run(), "exists");

    const made = await d.select().from(projects);
    assert.equal(made.length, 1);
    assert.equal(made[0].slug, "default");
    assert.equal(made[0].organizationId, ORG);
    const keys = await d.select().from(apiKeys);
    assert.equal(keys.length, 1);
    assert.equal(keys[0].keyHash, hashApiKey(key));
    assert.equal(keys[0].name, "Bootstrap");
    assert.deepEqual(keys[0].scopes, ["*"]);
    // The key authenticates the way a console key does.
    const active = await findActiveApiKeyByHash(hashApiKey(key), undefined, d as never);
    assert.equal(active?.projectId, made[0].id);
    // The log names the project, never the key.
    assert.equal(log.lines.length, 1);
    assert.ok(!log.lines.join("\n").includes(key.slice(4)));
  });

  it("puts the key in the oldest real project when the organization has one", async () => {
    const d = await db();
    await d
      .insert(projects)
      .values({ organizationId: ORG, name: "Sample", slug: "sample", isDemo: true });
    const [mine] = await d
      .insert(projects)
      .values({ organizationId: ORG, name: "Site Copilot", slug: "site-copilot" })
      .returning();
    await d.insert(projects).values({ organizationId: OTHER_ORG, name: "Other", slug: "other" });
    const key = generateApiKey().plaintext;
    assert.equal(
      await bootstrapApiKey(d as unknown as BootstrapKeyDb, ORG, key, quietLog()),
      "created",
    );
    const [stored] = await d
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.keyHash, hashApiKey(key)));
    assert.equal(stored.projectId, mine.id);
    assert.equal((await d.select().from(projects)).length, 3);
  });

  it("a revoked key stays revoked across restarts", async () => {
    const d = await db();
    const key = generateApiKey().plaintext;
    await bootstrapApiKey(d as unknown as BootstrapKeyDb, ORG, key, quietLog());
    await d.update(apiKeys).set({ revokedAt: new Date() });
    assert.equal(
      await bootstrapApiKey(d as unknown as BootstrapKeyDb, ORG, key, quietLog()),
      "exists",
    );
    assert.equal(await findActiveApiKeyByHash(hashApiKey(key), undefined, d as never), null);
  });

  it("two processes at once store one project and one key", async () => {
    const d = await db();
    const key = generateApiKey().plaintext;
    const results = await Promise.all([
      bootstrapApiKey(d as unknown as BootstrapKeyDb, ORG, key, quietLog()),
      bootstrapApiKey(d as unknown as BootstrapKeyDb, ORG, key, quietLog()),
    ]);
    assert.deepEqual([...results].sort(), ["created", "exists"]);
    assert.equal((await d.select().from(projects)).length, 1);
    assert.equal((await d.select().from(apiKeys)).length, 1);
  });

  it("refuses a weak key without quoting it, and stores nothing", async () => {
    const d = await db();
    const log = quietLog();
    const weak = "rtl_changeme";
    assert.equal(await bootstrapApiKey(d as unknown as BootstrapKeyDb, ORG, weak, log), "invalid");
    assert.equal((await d.select().from(apiKeys)).length, 0);
    assert.equal((await d.select().from(projects)).length, 0);
    assert.match(log.lines[0], /RATEL_BOOTSTRAP_API_KEY was not used/);
    assert.ok(!log.lines[0].includes("changeme"));
  });

  it("accepts what generateApiKey makes and refuses other shapes", () => {
    assert.equal(bootstrapKeyProblem(generateApiKey().plaintext), null);
    assert.equal(bootstrapKeyProblem(`rtl_${"a1".repeat(24)}`), null);
    assert.notEqual(bootstrapKeyProblem("sk-proj-abc"), null);
    assert.notEqual(bootstrapKeyProblem("rtl_…"), null);
    assert.notEqual(bootstrapKeyProblem(`rtl_${"a".repeat(31)}`), null);
  });
});
