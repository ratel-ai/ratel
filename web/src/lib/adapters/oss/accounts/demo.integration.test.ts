import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { DEMO_SESSION_TTL_MS, DEMO_VISITOR_EXTERNAL_ID, launchDemo } from "./demo";
import { setRole } from "./members";
import { tokenHash } from "./password";
import type { AccountsDb } from "./store";
import { checkPassword, createAccount, createSession, sessionAccount } from "./store";

const LOCAL_ORG = "00000000-0000-4000-8000-000000000001";
const DEMO_PROJECT = "11111111-1111-4111-8111-111111111111";
const REAL_PROJECT = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-14T10:00:00Z");
const ADMIN = { email: "admin@localhost", name: "Admin", password: "correct horse battery" };

async function install(
  options: { admin?: boolean; demo?: boolean; real?: boolean } = {},
): Promise<AccountsDb> {
  const { admin = true, demo = true, real = false } = options;
  const db = drizzle(await createMigratedPGlite()) as unknown as AccountsDb;
  if (admin) await createAccount(db, { ...ADMIN, role: "admin", externalId: "local-operator" });
  if (demo) await addProject(db, DEMO_PROJECT, "site-copilot", true);
  if (real) await addProject(db, REAL_PROJECT, "checkout-agent", false);
  return db;
}

async function addProject(db: AccountsDb, id: string, slug: string, isDemo: boolean) {
  await db.execute(
    sql`insert into projects (id, organization_id, name, slug, is_demo) values (${id}, ${LOCAL_ORG}, ${slug}, ${slug}, ${isDemo})`,
  );
}

/** The one statement of `scripts/demo-link.sh`, as the script sends it to psql. */
const LINK_SQL = (() => {
  const script = readFileSync(
    fileURLToPath(new URL("../../../../../../scripts/demo-link.sh", import.meta.url)),
    "utf8",
  );
  const body = /<<'SQL'\n([\s\S]*?)\nSQL\n/.exec(script)?.[1];
  assert.ok(body, "scripts/demo-link.sh holds its statement in a <<'SQL' heredoc");
  return body;
})();

/** What `scripts/demo-link.sh` answers: a token, or `refused:<reason>`. */
async function runLinkScript(db: AccountsDb): Promise<string> {
  const result = (await db.execute(sql.raw(LINK_SQL))) as unknown as {
    rows: Array<{ answer: string }>;
  };
  const answer = result.rows[0]?.answer;
  assert.ok(answer);
  return answer;
}

async function issueLink(db: AccountsDb): Promise<string> {
  const token = await runLinkScript(db);
  assert.match(token, /^[0-9a-f]{64}$/);
  return token;
}

/** A token kept as the script keeps it, for a state the script itself refuses to link. */
async function insertToken(db: AccountsDb, expiresAt?: Date): Promise<string> {
  const token = randomBytes(32).toString("hex");
  await db.execute(
    sql`insert into local_demo_launches (token_hash, expires_at) values (${tokenHash(token)}, ${
      expiresAt ? expiresAt.toISOString() : sql`now() + interval '15 minutes'`
    })`,
  );
  return token;
}

const open = { enabled: true };

describe("demo launch link", () => {
  it("signs a fresh browser in as the demo visitor, a member, and names the demo project", async () => {
    const db = await install();
    const token = await issueLink(db);
    const launch = await launchDemo(db, { token, ...open }, NOW);
    assert.equal(launch.ok, true);
    if (!launch.ok) return;
    assert.equal(launch.projectId, DEMO_PROJECT);
    assert.equal(launch.expiresAt.getTime(), NOW.getTime() + DEMO_SESSION_TTL_MS);
    const visitor = await sessionAccount(db, launch.session, NOW, true);
    assert.equal(visitor?.externalId, DEMO_VISITOR_EXTERNAL_ID);
    assert.equal(visitor?.role, "member");
  });

  it("works once: a second use of the same link is refused", async () => {
    const db = await install();
    const token = await issueLink(db);
    assert.equal((await launchDemo(db, { token, ...open }, NOW)).ok, true);
    const again = await launchDemo(db, { token, ...open }, NOW);
    assert.equal(again.ok, false);
    if (!again.ok) assert.equal(again.reason, "token");
  });

  it("refuses an expired, an unknown and an empty token", async () => {
    const db = await install();
    const expired = await insertToken(db, new Date(NOW.getTime() - 1));
    for (const token of [expired, "not-a-token", ""]) {
      const launch = await launchDemo(db, { token, ...open }, NOW);
      assert.equal(launch.ok, false, token);
      if (!launch.ok) assert.equal(launch.reason, "token");
    }
  });

  it("a new link launches again, and reuses the one demo visitor", async () => {
    const db = await install();
    const first = await launchDemo(db, { token: await issueLink(db), ...open }, NOW);
    const second = await launchDemo(db, { token: await issueLink(db), ...open }, NOW);
    assert.ok(first.ok && second.ok);
    const visitors = (await db.execute(
      sql`select count(*)::int as n from local_accounts where external_id = ${DEMO_VISITOR_EXTERNAL_ID}`,
    )) as unknown as { rows: Array<{ n: number }> };
    assert.equal(visitors.rows[0]?.n, 1);
    assert.ok(await sessionAccount(db, first.session, NOW, true));
    assert.ok(await sessionAccount(db, second.session, NOW, true));
  });

  it("is refused while demo links are off, and the link stays unused", async () => {
    const db = await install();
    const token = await issueLink(db);
    const off = await launchDemo(db, { token, enabled: false }, NOW);
    assert.equal(off.ok, false);
    if (!off.ok) assert.equal(off.reason, "off");
    assert.equal((await launchDemo(db, { token, ...open }, NOW)).ok, true);
  });

  it("is refused when the install holds a project that is not a demo", async () => {
    const db = await install({ real: true });
    const launch = await launchDemo(db, { token: await insertToken(db), ...open }, NOW);
    assert.equal(launch.ok, false);
    if (!launch.ok) assert.equal(launch.reason, "real-data");
  });

  it("is refused before the demo data is loaded", async () => {
    const db = await install({ demo: false });
    const launch = await launchDemo(db, { token: await insertToken(db), ...open }, NOW);
    assert.equal(launch.ok, false);
    if (!launch.ok) assert.equal(launch.reason, "no-demo");
  });

  it("is refused while the install has no admin, so the setup page stays first", async () => {
    const db = await install({ admin: false });
    const launch = await launchDemo(db, { token: await insertToken(db), ...open }, NOW);
    assert.equal(launch.ok, false);
    if (!launch.ok) assert.equal(launch.reason, "setup");
  });
});

describe("scripts/demo-link.sh", () => {
  it("makes a token only for a demo-only install with an admin, and keeps only its hash", async () => {
    assert.equal(await runLinkScript(await install({ real: true })), "refused:real-data");
    assert.equal(await runLinkScript(await install({ demo: false })), "refused:no-demo");
    assert.equal(await runLinkScript(await install({ admin: false })), "refused:setup");
    const db = await install();
    const token = await issueLink(db);
    const kept = (await db.execute(sql`select token_hash from local_demo_launches`)) as unknown as {
      rows: Array<{ token_hash: string }>;
    };
    assert.deepEqual(
      kept.rows.map((row) => row.token_hash),
      [tokenHash(token)],
    );
  });
});

describe("demo visitor's session", () => {
  async function launched(db: AccountsDb): Promise<string> {
    const launch = await launchDemo(db, { token: await issueLink(db), ...open }, NOW);
    assert.ok(launch.ok);
    return launch.session;
  }

  it("ends when the install gets a project that is not a demo", async () => {
    const db = await install();
    const session = await launched(db);
    await addProject(db, REAL_PROJECT, "checkout-agent", false);
    assert.equal(await sessionAccount(db, session, NOW, true), null);
    await db.execute(sql`delete from projects where id = ${REAL_PROJECT}`);
    assert.equal(await sessionAccount(db, session, NOW, true), null, "and does not come back");
  });

  it("ends when demo links are turned off", async () => {
    const db = await install();
    const session = await launched(db);
    assert.equal(await sessionAccount(db, session, NOW, false), null);
    assert.equal(await sessionAccount(db, session, NOW), null, "off unless the caller says on");
  });

  it("ends after a day", async () => {
    const db = await install();
    const session = await launched(db);
    const later = new Date(NOW.getTime() + DEMO_SESSION_TTL_MS + 1);
    assert.equal(await sessionAccount(db, session, later, true), null);
  });

  it("stays a member: the visitor cannot be made an admin, and a forced row is read as member", async () => {
    const db = await install();
    const session = await launched(db);
    const visitor = await sessionAccount(db, session, NOW, true);
    assert.ok(visitor);
    const change = await setRole(db, visitor.id, "admin");
    assert.equal(change.ok, false);
    await db.execute(
      sql`update local_accounts set role = 'admin' where external_id = ${DEMO_VISITOR_EXTERNAL_ID}`,
    );
    assert.equal((await sessionAccount(db, session, NOW, true))?.role, "member");
  });

  it("has no password to sign in with", async () => {
    const db = await install();
    await launched(db);
    const visitor = await sessionAccount(db, await launched(db), NOW, true);
    assert.ok(visitor);
    for (const password of ["", "disabled", "!"]) {
      assert.equal(await checkPassword(db, visitor.email, password), null);
    }
  });

  it("an admin's session is not touched by the demo rules", async () => {
    const db = await install({ real: true });
    const admin = await checkPassword(db, ADMIN.email, ADMIN.password);
    assert.ok(admin);
    const { token } = await createSession(db, admin.id, NOW);
    assert.equal((await sessionAccount(db, token, NOW, false))?.role, "admin");
  });
});
