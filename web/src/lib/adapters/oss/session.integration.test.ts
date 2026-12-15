import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { memberEmailContract } from "@/lib/contracts/session-member-email-contract";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { DEMO_VISITOR_EXTERNAL_ID, launchDemo } from "./accounts/demo";
import { type AccountsDb, createAccount, createSession, deleteSession } from "./accounts/store";
import { createOssSession, LOCAL_ORGANIZATION_ID } from "./session";

const ORGANIZATION = { id: LOCAL_ORGANIZATION_ID, name: "Acme", slug: "local" };
const OTHER = "00000000-0000-4000-8000-000000000999";

async function fixture() {
  const db = drizzle(await createMigratedPGlite()) as unknown as AccountsDb;
  const admin = await createAccount(db, {
    email: "ada@example.com",
    name: "Ada",
    password: "correct horse battery",
    role: "admin",
    externalId: "local-operator",
  });
  const member = await createAccount(db, {
    email: "bob@example.com",
    name: "Bob",
    password: "correct horse battery",
    role: "member",
  });
  let token: string | null = null;
  const port = createOssSession({
    db: () => db,
    token: async () => token,
    organization: () => ORGANIZATION,
  });
  return { db, admin, member, port, signIn: (t: string | null) => (token = t) };
}

describe("oss session", () => {
  it("is nobody without a session cookie, or with an unknown one", async () => {
    const { port, signIn } = await fixture();
    assert.equal(await port.resolveSession(), null);
    signIn("forged");
    assert.equal(await port.resolveSession(), null);
  });

  it("is the signed-in account, with its role, until logout", async () => {
    const { db, admin, member, port, signIn } = await fixture();
    const adminSession = await createSession(db, admin.id);
    signIn(adminSession.token);
    const session = await port.resolveSession();
    assert.equal(session?.user.email, "ada@example.com");
    assert.equal(session?.user.externalId, "local-operator");
    assert.equal(session?.role, "admin");
    assert.deepEqual(session?.memberships, [{ organization: ORGANIZATION, role: "admin" }]);

    const memberSession = await createSession(db, member.id);
    signIn(memberSession.token);
    assert.equal((await port.resolveSession())?.role, "member");

    await deleteSession(db, memberSession.token);
    assert.equal(await port.resolveSession(), null);
  });

  it("counts the accounts, and finds a person's organization by externalId", async () => {
    const { member, port } = await fixture();
    assert.equal(await port.countMembers(LOCAL_ORGANIZATION_ID), 2);
    assert.equal(await port.countMembers(OTHER), 0);
    assert.deepEqual(await port.userMemberships?.(member.externalId), [
      { organization: ORGANIZATION, role: "member" },
    ]);
    assert.deepEqual(await port.userMemberships?.("nobody"), []);
  });

  it("is the demo visitor, a member, only while demo links are on and every project is a demo", async () => {
    const { db, admin: fixtureAdmin } = await fixture();
    const project = (id: string, slug: string, isDemo: boolean) =>
      db.execute(
        sql`insert into projects (id, organization_id, name, slug, is_demo) values (${id}, ${LOCAL_ORGANIZATION_ID}, ${slug}, ${slug}, ${isDemo})`,
      );
    await project("11111111-1111-4111-8111-111111111111", "site-copilot", true);
    const made = (await db.execute(sql`
      with made as (select replace(gen_random_uuid()::text, '-', '') as token),
      kept as (insert into local_demo_launches (token_hash) select encode(sha256(convert_to(token, 'UTF8')), 'hex') from made)
      select token from made`)) as unknown as { rows: Array<{ token: string }> };
    const launch = await launchDemo(db, { token: made.rows[0]?.token ?? "", enabled: true });
    assert.ok(launch.ok);
    let demoLaunch = true;
    const port = createOssSession({
      db: () => db,
      token: async () => launch.session,
      demoLaunch: () => demoLaunch,
      organization: () => ORGANIZATION,
    });
    const session = await port.resolveSession();
    assert.equal(session?.user.externalId, DEMO_VISITOR_EXTERNAL_ID);
    assert.equal(session?.role, "member");
    // A normal member of the sample project: no support-session treatment.
    assert.equal(await port.actingAs(), null);
    assert.deepEqual(await port.userMemberships?.(DEMO_VISITOR_EXTERNAL_ID), [
      { organization: ORGANIZATION, role: "member" },
    ]);

    const admin = createOssSession({
      db: () => db,
      token: async () => adminToken,
      demoLaunch: () => true,
      organization: () => ORGANIZATION,
    });
    const adminToken = (await createSession(db, fixtureAdmin.id)).token;
    assert.equal(await admin.actingAs(), null, "an admin is not restricted");
    // Member parity on the sample project, but no new project: it would outlive the demo.
    assert.equal(await port.mayCreateProjects?.(), false);
    assert.equal(await admin.mayCreateProjects?.(), true);

    demoLaunch = false;
    assert.equal(await port.resolveSession(), null, "links turned off");
    assert.equal(await port.actingAs(), null);
    demoLaunch = true;
    await project("22222222-2222-4222-8222-222222222222", "checkout-agent", false);
    assert.equal(await port.resolveSession(), null, "a real project arrived");
    assert.deepEqual(await port.userMemberships?.(DEMO_VISITOR_EXTERNAL_ID), []);
    const offPort = createOssSession({
      db: () => db,
      token: async () => launch.session,
      organization: () => ORGANIZATION,
    });
    assert.equal(await offPort.resolveSession(), null, "no setting means off");
  });

  it("is nobody when no database is configured", async () => {
    const port = createOssSession({
      db: () => null,
      token: async () => "x",
      organization: () => ORGANIZATION,
    });
    assert.equal(await port.resolveSession(), null);
    assert.equal(await port.memberEmail?.(LOCAL_ORGANIZATION_ID, "local-operator"), null);
  });
});

memberEmailContract("oss", async () => {
  const { port, member } = await fixture();
  return {
    port,
    organizationId: LOCAL_ORGANIZATION_ID,
    member: { externalId: member.externalId, email: "bob@example.com" },
    otherOrganizationId: OTHER,
  };
});
