import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { memberEmailContract } from "@/lib/contracts/session-member-email-contract";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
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
