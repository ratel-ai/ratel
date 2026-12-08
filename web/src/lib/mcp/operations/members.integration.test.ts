import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import pino from "pino";
import { inviteValid } from "@/lib/adapters/oss/accounts/members";
import { type AccountsDb, createAccount, listAccounts } from "@/lib/adapters/oss/accounts/store";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { buildRegistry } from "@/lib/mcp/registry";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  changeMemberRole,
  createMemberInvite,
  listMembers,
  type MembersDeps,
  removeMember,
} from "@/lib/views/members/actions";
import { memberOperations } from "./members";

/**
 * The open-source Members (ADR-0021, RTL-1999): the console's actions and the MCP operations run
 * the same check, an organization admin only, and never a project key.
 */

const ORG = "00000000-0000-4000-8000-000000000001";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const PASSWORD = "correct horse battery";
const organization = { id: ORG, slug: "local", effectivePlan: "oss" };

async function fixture(openSource = true) {
  const db = drizzle(await createMigratedPGlite()) as unknown as AccountsDb;
  const admin = await createAccount(db, {
    email: "ada@example.com",
    name: "Ada",
    password: PASSWORD,
    role: "admin",
  });
  const member = await createAccount(db, {
    email: "bob@example.com",
    name: "Bob",
    password: PASSWORD,
    role: "member",
  });
  const deps: MembersDeps = {
    db: () => db,
    openSource: () => openSource,
    baseUrl: () => "https://ratel.example.com",
    now: () => new Date(),
  };
  const registry = buildRegistry(memberOperations(deps));
  const call = (id: string, params: Record<string, unknown>, auth: McpAuthContext) =>
    dispatchOperation(
      id,
      { projectId: PROJECT, ...params },
      {
        registry,
        auth,
        onHold: async () => false,
        projectOwner: async () => ({ organizationId: ORG }),
        logger: pino({ level: "silent" }),
      },
    );
  return { db, admin, member, deps, call };
}

const person = (role: "admin" | "member", userId: string): McpAuthContext => ({
  kind: "oauth",
  externalUserId: userId,
  userId,
  memberships: [{ organizationId: ORG, role, organization }],
});
const FULL_KEY: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization,
};

describe("the Members actions (console)", () => {
  it("an admin lists the people and makes a single-use invite link", async () => {
    const { db, admin, deps } = await fixture();
    const list = await listMembers({ role: "admin", accountId: admin.id }, deps);
    assert.ok(list.ok);
    assert.deepEqual(
      list.members.map((m) => [m.email, m.role, m.you]),
      [
        ["ada@example.com", "admin", true],
        ["bob@example.com", "member", false],
      ],
    );
    const invite = await createMemberInvite(
      { role: "admin", accountId: admin.id },
      { role: "member" },
      deps,
    );
    assert.ok(invite.ok);
    const token = new URL(invite.link).searchParams.get("token") ?? "";
    assert.match(invite.link, /^https:\/\/ratel\.example\.com\/join\?token=/);
    assert.equal(await inviteValid(db, token), "member");
    const after = await listMembers({ role: "admin", accountId: admin.id }, deps);
    assert.ok(after.ok);
    assert.equal(after.invites.length, 1);
    assert.doesNotMatch(JSON.stringify(after), new RegExp(token), "the list never holds a token");
  });

  it("a member, and no person at all, cannot open Members or change a role", async () => {
    const { admin, member, deps } = await fixture();
    for (const caller of [
      { role: "member" as const, accountId: member.id },
      { role: null, accountId: null },
    ]) {
      assert.equal((await listMembers(caller, deps)).ok, false);
      assert.equal((await createMemberInvite(caller, { role: "admin" }, deps)).ok, false);
      const change = await changeMemberRole(caller, { memberId: member.id, role: "admin" }, deps);
      assert.deepEqual(change.ok ? null : change.error, "forbidden");
      assert.equal((await removeMember(caller, { memberId: admin.id }, deps)).ok, false);
    }
  });

  it("the last admin cannot be removed or demoted", async () => {
    const { admin, deps } = await fixture();
    const caller = { role: "admin" as const, accountId: admin.id };
    const demote = await changeMemberRole(caller, { memberId: admin.id, role: "member" }, deps);
    assert.equal(demote.ok ? null : demote.error, "last_admin");
    const remove = await removeMember(caller, { memberId: admin.id }, deps);
    assert.equal(remove.ok ? null : remove.error, "last_admin");
  });

  it("the Cloud edition never reaches them", async () => {
    const { admin, deps } = await fixture(false);
    const list = await listMembers({ role: "admin", accountId: admin.id }, deps);
    assert.equal(list.ok ? null : list.error, "unavailable");
  });
});

describe("the Members operations (MCP)", () => {
  it("an admin lists, changes a role and removes a member, as the console does", async () => {
    const { db, member, call } = await fixture();
    const admin = person("admin", "user-ada");
    const listed = await call("list_members", {}, admin);
    assert.ok(listed.ok, JSON.stringify(listed));
    const promoted = await call(
      "change_member_role",
      { memberId: member.id, role: "admin" },
      admin,
    );
    assert.ok(promoted.ok, JSON.stringify(promoted));
    assert.equal((await listAccounts(db)).find((a) => a.id === member.id)?.role, "admin");
    const removed = await call("remove_member", { memberId: member.id }, admin);
    assert.ok(removed.ok, JSON.stringify(removed));
    assert.equal((await listAccounts(db)).length, 1);
  });

  it("a full-access project key and a member are refused every Members operation", async () => {
    const { db, admin, member, call } = await fixture();
    for (const auth of [FULL_KEY, person("member", member.id)]) {
      for (const [id, params] of [
        ["list_members", {}],
        ["change_member_role", { memberId: member.id, role: "admin" }],
        ["remove_member", { memberId: admin.id }],
        ["revoke_member_invite", { inviteId: "22222222-2222-4222-8222-222222222222" }],
      ] as const) {
        const result = await call(id, params, auth);
        assert.deepEqual(
          [result.ok, (result as { error?: string }).error],
          [false, "forbidden"],
          `${auth.kind} ${id}`,
        );
      }
    }
    assert.equal((await listAccounts(db)).length, 2, "nothing changed");
  });

  it("the last admin stays: a conflict over MCP too", async () => {
    const { admin, call } = await fixture();
    const result = await call("remove_member", { memberId: admin.id }, person("admin", "user-ada"));
    assert.deepEqual([result.ok, (result as { error?: string }).error], [false, "conflict"]);
  });
});
