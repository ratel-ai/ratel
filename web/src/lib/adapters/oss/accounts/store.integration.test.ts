import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { hashPassword, tokenHash, verifyPassword } from "./password";
import { localSetupTokens } from "./schema";
import {
  type AccountsDb,
  bootstrapAccounts,
  checkPassword,
  countAccounts,
  createAccount,
  createSession,
  deleteSession,
  issueSetupToken,
  SESSION_TTL_MS,
  sessionAccount,
  setupFirstAdmin,
} from "./store";

async function db(): Promise<AccountsDb> {
  return drizzle(await createMigratedPGlite()) as unknown as AccountsDb;
}

const ADMIN = { email: " Ada@Example.com ", name: "Ada", password: "correct horse battery" };

function quietLog() {
  const lines: string[] = [];
  return { lines, info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m) };
}

describe("passwords", () => {
  it("a hash matches its password only, and never holds it", async () => {
    const hash = await hashPassword("correct horse battery");
    assert.doesNotMatch(hash, /correct/);
    assert.equal(await verifyPassword("correct horse battery", hash), true);
    assert.equal(await verifyPassword("correct horse batterY", hash), false);
    assert.equal(await verifyPassword("x", "not-a-hash"), false);
  });
});

describe("sign-in", () => {
  it("logs in with the right password, and refuses a bad one or an unknown email", async () => {
    const d = await db();
    const made = await createAccount(d, { ...ADMIN, role: "admin" });
    assert.equal(made.email, "ada@example.com");
    assert.deepEqual(await checkPassword(d, "ADA@example.com", ADMIN.password), made);
    assert.equal(await checkPassword(d, ADMIN.email, "wrong password!!"), null);
    assert.equal(await checkPassword(d, "bob@example.com", ADMIN.password), null);
  });

  it("a session token names its account until logout or expiry", async () => {
    const d = await db();
    const account = await createAccount(d, { ...ADMIN, role: "admin" });
    const now = new Date("2026-12-08T10:00:00Z");
    const { token } = await createSession(d, account.id, now);
    assert.deepEqual(await sessionAccount(d, token, now), account);
    assert.equal(await sessionAccount(d, `${token}x`, now), null);
    assert.equal(await sessionAccount(d, null, now), null);
    const later = new Date(now.getTime() + SESSION_TTL_MS + 1);
    assert.equal(await sessionAccount(d, token, later), null);

    const second = await createSession(d, account.id, now);
    await deleteSession(d, second.token, now);
    assert.equal(await sessionAccount(d, second.token, now), null);
  });
});

describe("first admin", () => {
  it("is made once with the setup token, which then fails", async () => {
    const d = await db();
    const token = await issueSetupToken(d);
    const bad = await setupFirstAdmin(d, { ...ADMIN, token: "nope" });
    assert.equal(bad.ok, false);
    assert.equal(await countAccounts(d), 0);

    const made = await setupFirstAdmin(d, { ...ADMIN, token });
    assert.equal(made.ok, true);
    assert.equal(made.ok && made.account.role, "admin");
    // The one person of the releases without a login: an upgrade keeps what they had.
    assert.equal(made.ok && made.account.externalId, "local-operator");

    const again = await setupFirstAdmin(d, { ...ADMIN, email: "eve@example.com", token });
    assert.deepEqual(again.ok ? null : again.reason, "done");
    assert.equal(await countAccounts(d), 1);
  });

  it("a new token replaces the old one, and an expired token fails", async () => {
    const d = await db();
    const first = await issueSetupToken(d);
    const second = await issueSetupToken(d);
    assert.equal((await setupFirstAdmin(d, { ...ADMIN, token: first })).ok, false);
    const tomorrow = new Date(Date.now() + 25 * 60 * 60 * 1000);
    const late = await setupFirstAdmin(d, { ...ADMIN, token: second }, tomorrow);
    assert.equal(late.ok ? null : late.reason, "token");
  });

  it("refuses a short password before it looks at the token", async () => {
    const d = await db();
    const token = await issueSetupToken(d);
    const short = await setupFirstAdmin(d, { ...ADMIN, password: "short", token });
    assert.equal(short.ok ? null : short.reason, "invalid");
    assert.equal((await setupFirstAdmin(d, { ...ADMIN, token })).ok, true);
  });
});

describe("boot", () => {
  it("the headless settings make the first admin, once", async () => {
    const d = await db();
    const log = quietLog();
    const login = { adminEmail: "ops@example.com", adminPassword: "a long admin password" };
    assert.equal(await bootstrapAccounts(d, login, "http://x", log), "created");
    assert.ok(await checkPassword(d, "ops@example.com", "a long admin password"));
    assert.equal(await bootstrapAccounts(d, login, "http://x", log), "exists");
    assert.equal(await countAccounts(d), 1);
    assert.doesNotMatch(log.lines.join("\n"), /a long admin password/);
  });

  it("without them, prints a setup link whose token works", async () => {
    const d = await db();
    const log = quietLog();
    assert.equal(await bootstrapAccounts(d, {}, "https://ratel.example.com/", log), "token");
    const url = log.lines.join("\n").match(/https:\/\/ratel\.example\.com\/setup\?token=(\S+)/);
    assert.ok(url, log.lines.join("\n"));
    const [row] = await d.select().from(localSetupTokens);
    assert.equal(row?.tokenHash, tokenHash(url[1] ?? ""));
    assert.equal((await setupFirstAdmin(d, { ...ADMIN, token: url[1] ?? "" })).ok, true);
  });

  it("a weak headless password is not used: the setup link is printed instead", async () => {
    const d = await db();
    const log = quietLog();
    const login = { adminEmail: "ops@example.com", adminPassword: "short" };
    assert.equal(await bootstrapAccounts(d, login, "http://x", log), "token");
    assert.match(log.lines.join("\n"), /were not used/);
  });
});
