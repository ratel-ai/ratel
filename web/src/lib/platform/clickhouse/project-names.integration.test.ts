import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite, organizations } from "@/lib/platform/db/test-support";
import { projects } from "@/lib/platform/projects/schema";
import { RQL_CLICKHOUSE_TABLES } from "@/lib/synthesis/rql/clickhouse/access";
import { syncProjectNames } from "./project-names";
import { telemetryProjectDeletes } from "./schema";
import { CLICKHOUSE_SKIP, createTestClickHouse, type TestClickHouse } from "./test-support";
import { deleteRemovedProjects } from "./upkeep";

/** The names of projects and organizations in ClickHouse. Against `TEST_CLICKHOUSE_URL`. */

const skip = CLICKHOUSE_SKIP;
const ORG = "22222222-2222-4222-8222-222222222222";
const GONE_ORG = "33333333-3333-4333-8333-333333333333";
const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "11111111-1111-4111-8111-111111111112";

let ch: TestClickHouse;
before(async () => {
  if (!skip) ch = await createTestClickHouse();
});
after(async () => {
  if (!skip) await ch.drop();
});

/** The organizations the edition knows, and how often each was asked for. */
function directory(names: Record<string, string>) {
  const asked: string[] = [];
  const getOrganization = async (id: string) => {
    asked.push(id);
    return names[id] ? { id, name: names[id], slug: "acme" } : null;
  };
  return { asked, getOrganization };
}

async function setup() {
  await ch.client.command({ query: "TRUNCATE TABLE project_names" });
  const db = drizzle(await createMigratedPGlite(), { schema }) as unknown as ReturnType<
    typeof getDb
  >;
  await db.insert(organizations).values([
    { id: ORG, name: "Acme", slug: "acme" },
    { id: GONE_ORG, name: "Gone", slug: "gone" },
  ]);
  await db.insert(projects).values([
    { id: P1, organizationId: ORG, name: "Support", slug: "support" },
    { id: P2, organizationId: ORG, name: "Demo", slug: "demo", isDemo: true },
  ]);
  return db;
}

async function stored() {
  const result = await ch.client.query({
    query: `SELECT project_name, organization_name, is_demo FROM project_names FINAL
      ORDER BY project_id`,
    format: "JSONEachRow",
  });
  return result.json();
}

test("the first run writes each project with its organization's name", { skip }, async () => {
  const db = await setup();
  const { asked, getOrganization } = directory({ [ORG]: "Acme" });
  assert.deepEqual(await syncProjectNames(ch.client, db, getOrganization), {
    projects: 2,
    removed: 0,
  });
  assert.deepEqual(await stored(), [
    { project_name: "Support", organization_name: "Acme", is_demo: false },
    { project_name: "Demo", organization_name: "Acme", is_demo: true },
  ]);
  assert.deepEqual(asked, [ORG], "one read per organization");
});

test("a rename replaces the old name", { skip }, async () => {
  const db = await setup();
  await syncProjectNames(ch.client, db, directory({ [ORG]: "Acme" }).getOrganization);
  await db.update(projects).set({ name: "Help desk" }).where(eq(projects.id, P1));
  await syncProjectNames(ch.client, db, directory({ [ORG]: "Acme Ltd" }).getOrganization);
  assert.deepEqual(await stored(), [
    { project_name: "Help desk", organization_name: "Acme Ltd", is_demo: false },
    { project_name: "Demo", organization_name: "Acme Ltd", is_demo: true },
  ]);
});

test("a project that Postgres no longer has loses its row", { skip }, async () => {
  const db = await setup();
  const { getOrganization } = directory({ [ORG]: "Acme" });
  await syncProjectNames(ch.client, db, getOrganization);
  await db.delete(projects).where(eq(projects.id, P2));
  assert.deepEqual(await syncProjectNames(ch.client, db, getOrganization), {
    projects: 1,
    removed: 1,
  });
  assert.equal((await stored()).length, 1);
  assert.equal((await syncProjectNames(ch.client, db, getOrganization)).removed, 0);
});

test("the delete of a removed project deletes its name", { skip }, async () => {
  const db = await setup();
  await syncProjectNames(ch.client, db, directory({ [ORG]: "Acme" }).getOrganization);
  await db.insert(telemetryProjectDeletes).values({ projectId: P1 });
  await deleteRemovedProjects(ch.client, db);
  assert.equal((await stored()).length, 1);
});

test("a project whose organization is unknown keeps its own name", { skip }, async () => {
  const db = await setup();
  await db.update(projects).set({ organizationId: GONE_ORG }).where(eq(projects.id, P1));
  await syncProjectNames(ch.client, db, directory({ [ORG]: "Acme" }).getOrganization);
  assert.deepEqual((await stored())[0], {
    project_name: "Support",
    organization_name: "",
    is_demo: false,
  });
});

test("RQL has no access to the names", () => {
  assert.equal((RQL_CLICKHOUSE_TABLES as readonly string[]).includes("project_names"), false);
});
