import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  acceptInvite,
  createInvite,
  INVITE_TTL_MS,
  inviteValid,
  listInvites,
  removeAccount,
  revokeInvite,
  setRole,
} from "./members";
import {
  type AccountsDb,
  checkPassword,
  createAccount,
  createSession,
  listAccounts,
  sessionAccount,
} from "./store";

const PASSWORD = "correct horse battery";

async function fixture() {
  const db = drizzle(await createMigratedPGlite()) as unknown as AccountsDb;
  const admin = await createAccount(db, {
    email: "ada@example.com",
    name: "Ada",
    password: PASSWORD,
    role: "admin",
  });
  return { db, admin };
}

const joiner = { email: "bob@example.com", name: "Bob", password: PASSWORD };

describe("invites", () => {
  it("a new person sets a password with the link once, and the link then fails", async () => {
    const { db, admin } = await fixture();
    const invite = await createInvite(db, { role: "member", createdBy: admin.id });
    assert.equal(await inviteValid(db, invite.token), "member");

    const joined = await acceptInvite(db, { ...joiner, token: invite.token });
    assert.equal(joined.ok, true);
    assert.equal(joined.ok && joined.account.role, "member");
    assert.ok(await checkPassword(db, "bob@example.com", PASSWORD), "Bob signs in");

    const again = await acceptInvite(db, {
      ...joiner,
      email: "eve@example.com",
      token: invite.token,
    });
    assert.equal(again.ok ? null : again.reason, "token");
    assert.equal(await inviteValid(db, invite.token), null);
    assert.equal((await listAccounts(db)).length, 2);
  });

  it("an invite for an admin makes an admin", async () => {
    const { db, admin } = await fixture();
    const invite = await createInvite(db, { role: "admin", createdBy: admin.id });
    const joined = await acceptInvite(db, { ...joiner, token: invite.token });
    assert.equal(joined.ok && joined.account.role, "admin");
  });

  it("an expired, revoked or wrong link fails", async () => {
    const { db, admin } = await fixture();
    // A minute ago, not a fixed date: the list below reads the real clock, and a fixed date expires.
    const now = new Date(Date.now() - 60_000);
    const old = await createInvite(db, { role: "member", createdBy: admin.id }, now);
    const later = new Date(now.getTime() + INVITE_TTL_MS + 1);
    assert.equal((await acceptInvite(db, { ...joiner, token: old.token }, later)).ok, false);
    assert.deepEqual(await listInvites(db, later), []);

    const revoked = await createInvite(db, { role: "member", createdBy: admin.id });
    assert.deepEqual(
      (await listInvites(db)).map((i) => i.id),
      [revoked.id, old.id],
    );
    assert.deepEqual(await revokeInvite(db, revoked.id), { ok: true });
    assert.equal((await acceptInvite(db, { ...joiner, token: revoked.token })).ok, false);
    assert.equal((await acceptInvite(db, { ...joiner, token: "nope" })).ok, false);
  });

  it("an email that has an account is refused, and the link still works for another", async () => {
    const { db, admin } = await fixture();
    const invite = await createInvite(db, { role: "member", createdBy: admin.id });
    const taken = await acceptInvite(db, {
      ...joiner,
      email: "ADA@example.com",
      token: invite.token,
    });
    assert.equal(taken.ok ? null : taken.reason, "taken");
    assert.equal((await acceptInvite(db, { ...joiner, token: invite.token })).ok, true);
  });

  it("a weak password is refused and the link is kept", async () => {
    const { db, admin } = await fixture();
    const invite = await createInvite(db, { role: "member", createdBy: admin.id });
    const weak = await acceptInvite(db, { ...joiner, password: "short", token: invite.token });
    assert.equal(weak.ok ? null : weak.reason, "invalid");
    assert.equal(await inviteValid(db, invite.token), "member");
  });
});

describe("roles and removal", () => {
  it("the last admin cannot be demoted or removed", async () => {
    const { db, admin } = await fixture();
    assert.equal((await setRole(db, admin.id, "member")).ok, false);
    assert.equal((await removeAccount(db, admin.id)).ok, false);

    const other = await createAccount(db, { ...joiner, role: "member" });
    assert.equal((await setRole(db, admin.id, "member")).ok, false, "still the only admin");
    assert.deepEqual(await setRole(db, other.id, "admin"), { ok: true });
    assert.deepEqual(await setRole(db, admin.id, "member"), { ok: true }, "now one of two");
    assert.equal((await removeAccount(db, other.id)).ok, false, "Bob is the last admin now");
  });

  it("removing a person ends the invites they made", async () => {
    const { db, admin } = await fixture();
    const bob = await createAccount(db, { ...joiner, role: "admin" });
    const bobs = await createInvite(db, { role: "admin", createdBy: bob.id });
    const adas = await createInvite(db, { role: "member", createdBy: admin.id });
    assert.deepEqual(await removeAccount(db, bob.id), { ok: true });
    assert.equal(await inviteValid(db, bobs.token), null, "Bob cannot come back with his link");
    assert.equal(await inviteValid(db, adas.token), "member", "Ada's invite is not touched");
  });

  it("making an admin a member ends the admin invites they made, not the member ones", async () => {
    const { db, admin } = await fixture();
    const bob = await createAccount(db, { ...joiner, role: "admin" });
    const asAdmin = await createInvite(db, { role: "admin", createdBy: bob.id });
    const asMember = await createInvite(db, { role: "member", createdBy: bob.id });
    const adas = await createInvite(db, { role: "admin", createdBy: admin.id });
    assert.deepEqual(await setRole(db, bob.id, "member"), { ok: true });
    assert.equal(await inviteValid(db, asAdmin.token), null);
    assert.equal(await inviteValid(db, asMember.token), "member");
    assert.equal(await inviteValid(db, adas.token), "admin");
  });

  it("removing a person signs them out", async () => {
    const { db } = await fixture();
    const bob = await createAccount(db, { ...joiner, role: "member" });
    const { token } = await createSession(db, bob.id);
    assert.ok(await sessionAccount(db, token));
    assert.deepEqual(await removeAccount(db, bob.id), { ok: true });
    assert.equal(await sessionAccount(db, token), null);
    assert.equal((await removeAccount(db, bob.id)).ok, false, "gone");
  });
});
