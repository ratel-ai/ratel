import { randomUUID } from "node:crypto";
import { and, count, eq, gt, lte, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type { OrgRole } from "@/lib/contracts/session";
import { DEMO_VISITOR_EXTERNAL_ID, demoOpen } from "./demo-state";
import {
  DUMMY_HASH,
  hashPassword,
  MIN_PASSWORD_LENGTH,
  newToken,
  tokenHash,
  verifyPassword,
} from "./password";
import { localAccounts, localSessions, localSetupTokens } from "./schema";

/** Any drizzle Postgres handle: node-postgres in the app, PGlite in tests. */
// biome-ignore lint/suspicious/noExplicitAny: the schema type differs between the two drivers
export type AccountsDb = PgDatabase<PgQueryResultHKT, any>;

export type Account = {
  id: string;
  externalId: string;
  email: string;
  name: string;
  role: OrgRole;
};

/**
 * The one person of the releases without a login. The first admin takes this `externalId`, so an
 * upgraded install keeps the rows keyed on it.
 */
export const FIRST_ADMIN_EXTERNAL_ID = "local-operator";

/** How long a sign-in lasts. */
export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/** How long a setup token printed at boot works. */
export const SETUP_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

const columns = {
  id: localAccounts.id,
  externalId: localAccounts.externalId,
  email: localAccounts.email,
  name: localAccounts.name,
  role: localAccounts.role,
};

const asAccount = (row: Omit<Account, "role"> & { role: string }): Account => ({
  ...row,
  role: row.role === "admin" ? "admin" : "member",
});

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** What is wrong with a new account's fields, or null. */
export function accountProblem(input: { email: string; name: string; password: string }) {
  const email = normalizeEmail(input.email);
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) return "Enter an email address.";
  if (!input.name.trim()) return "Enter a name.";
  if (input.password.length < MIN_PASSWORD_LENGTH) {
    return `The password needs at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  return null;
}

export async function countAccounts(db: AccountsDb): Promise<number> {
  const [row] = await db.select({ n: count() }).from(localAccounts);
  return Number(row?.n ?? 0);
}

export async function findAccount(db: AccountsDb, id: string): Promise<Account | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await db.select(columns).from(localAccounts).where(eq(localAccounts.id, id));
  return row ? asAccount(row) : null;
}

export async function findAccountByEmail(db: AccountsDb, email: string): Promise<Account | null> {
  const [row] = await db
    .select(columns)
    .from(localAccounts)
    .where(eq(localAccounts.email, normalizeEmail(email)));
  return row ? asAccount(row) : null;
}

export async function createAccount(
  db: AccountsDb,
  input: { email: string; name: string; password: string; role: OrgRole; externalId?: string },
): Promise<Account> {
  const [row] = await db
    .insert(localAccounts)
    .values({
      externalId: input.externalId ?? randomUUID(),
      email: normalizeEmail(input.email),
      name: input.name.trim(),
      passwordHash: await hashPassword(input.password),
      role: input.role,
    })
    .returning(columns);
  if (!row) throw new Error("the account was not created");
  return asAccount(row);
}

/**
 * The account an email and password name, or null. An unknown email costs the same scrypt
 * check as a wrong password, so the time does not tell which one was wrong.
 */
export async function checkPassword(
  db: AccountsDb,
  email: string,
  password: string,
): Promise<Account | null> {
  const [row] = await db
    .select({ ...columns, passwordHash: localAccounts.passwordHash })
    .from(localAccounts)
    .where(eq(localAccounts.email, normalizeEmail(email)));
  const ok = await verifyPassword(password, row?.passwordHash ?? DUMMY_HASH);
  if (!ok || !row) return null;
  const { passwordHash: _, ...account } = row;
  return asAccount(account);
}

/** Starts a session for an account: the token goes in the cookie, its hash in the table. */
export async function createSession(
  db: AccountsDb,
  accountId: string,
  now = new Date(),
  ttlMs = SESSION_TTL_MS,
): Promise<{ token: string; expiresAt: Date }> {
  const token = newToken();
  const expiresAt = new Date(now.getTime() + ttlMs);
  await db.insert(localSessions).values({ tokenHash: tokenHash(token), accountId, expiresAt });
  return { token, expiresAt };
}

/**
 * The account of a live session token, or null for an unknown or expired one. The demo visitor's
 * session (`demo.ts`) also needs `demoLaunch` (`RATEL_DEMO_LAUNCH`) and an install that holds only
 * demo projects, and is always a member, whatever its row says. `demoLaunch` is off unless the
 * caller passes the setting.
 */
export async function sessionAccount(
  db: AccountsDb,
  token: string | null | undefined,
  now = new Date(),
  demoLaunch = false,
): Promise<Account | null> {
  if (!token) return null;
  const [row] = await db
    .select(columns)
    .from(localSessions)
    .innerJoin(localAccounts, eq(localAccounts.id, localSessions.accountId))
    .where(and(eq(localSessions.tokenHash, tokenHash(token)), gt(localSessions.expiresAt, now)));
  if (!row) return null;
  if (row.externalId !== DEMO_VISITOR_EXTERNAL_ID) return asAccount(row);
  if (!(await demoOpen(db, demoLaunch))) {
    // Closed for good: a session does not come back if the real project goes or links turn on again.
    await db.delete(localSessions).where(eq(localSessions.accountId, row.id));
    return null;
  }
  return { ...asAccount(row), role: "member" };
}

/** Ends a session (sign-out). Also clears expired ones, so the table does not grow. */
export async function deleteSession(db: AccountsDb, token: string, now = new Date()) {
  await db.delete(localSessions).where(eq(localSessions.tokenHash, tokenHash(token)));
  await db.delete(localSessions).where(lte(localSessions.expiresAt, now));
}

/** A new setup token, replacing every earlier one. */
export async function issueSetupToken(db: AccountsDb, now = new Date()): Promise<string> {
  const token = newToken();
  await db.transaction(async (tx) => {
    await tx.delete(localSetupTokens);
    await tx.insert(localSetupTokens).values({
      tokenHash: tokenHash(token),
      expiresAt: new Date(now.getTime() + SETUP_TOKEN_TTL_MS),
    });
  });
  return token;
}

export type SetupResult =
  | { ok: true; account: Account }
  | { ok: false; reason: "done" | "token" | "invalid"; message: string };

/**
 * Makes the first admin with a setup token, once: a wrong or used token, or an install that
 * already has an account, is refused. One transaction under an advisory lock, so two setups at
 * the same time make one admin.
 */
export async function setupFirstAdmin(
  db: AccountsDb,
  input: { token: string; email: string; name: string; password: string },
  now = new Date(),
): Promise<SetupResult> {
  const problem = accountProblem(input);
  if (problem) return { ok: false, reason: "invalid", message: problem };
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('local_accounts_setup'))`);
    if ((await countAccounts(tx)) > 0) {
      return { ok: false, reason: "done", message: "This install already has an admin. Sign in." };
    }
    const used = await tx
      .delete(localSetupTokens)
      .where(
        and(
          eq(localSetupTokens.tokenHash, tokenHash(input.token.trim())),
          gt(localSetupTokens.expiresAt, now),
        ),
      )
      .returning({ tokenHash: localSetupTokens.tokenHash });
    if (used.length === 0) {
      return {
        ok: false,
        reason: "token",
        message: "The setup token is wrong or expired. Restart the server for a new one.",
      };
    }
    await tx.delete(localSetupTokens);
    const account = await createAccount(tx, {
      ...input,
      role: "admin",
      externalId: FIRST_ADMIN_EXTERNAL_ID,
    });
    return { ok: true, account };
  });
}

/** The account with this `externalId`, or null. */
export async function findAccountByExternalId(
  db: AccountsDb,
  externalId: string,
): Promise<Account | null> {
  const [row] = await db
    .select(columns)
    .from(localAccounts)
    .where(eq(localAccounts.externalId, externalId));
  return row ? asAccount(row) : null;
}

/** Every account, oldest first. */
export async function listAccounts(db: AccountsDb): Promise<Account[]> {
  const rows = await db.select(columns).from(localAccounts).orderBy(localAccounts.createdAt);
  return rows.map(asAccount);
}

/**
 * What the boot does while the install has no account: the headless settings make the first
 * admin, else a setup token is printed. Nothing happens once an account exists.
 */
export async function bootstrapAccounts(
  db: AccountsDb,
  login: { adminEmail?: string; adminPassword?: string },
  baseUrl: string,
  log: { info(message: string): void; warn(message: string): void },
): Promise<"exists" | "created" | "token"> {
  if ((await countAccounts(db)) > 0) return "exists";
  if (login.adminEmail && login.adminPassword) {
    const input = {
      email: login.adminEmail,
      name: "Admin",
      password: login.adminPassword,
    };
    const problem = accountProblem(input);
    if (!problem) {
      try {
        await createAccount(db, { ...input, role: "admin", externalId: FIRST_ADMIN_EXTERNAL_ID });
        log.info(
          `Login: made the first admin, ${normalizeEmail(input.email)}, from RATEL_ADMIN_EMAIL.`,
        );
        return "created";
      } catch (error) {
        // Another process made it first.
        if ((await countAccounts(db)) > 0) return "exists";
        throw error;
      }
    }
    log.warn(`Login: RATEL_ADMIN_EMAIL and RATEL_ADMIN_PASSWORD were not used: ${problem}`);
  } else if (login.adminEmail || login.adminPassword) {
    log.warn("Login: set both RATEL_ADMIN_EMAIL and RATEL_ADMIN_PASSWORD, or neither.");
  }
  const token = await issueSetupToken(db);
  const url = `${baseUrl.replace(/\/+$/, "")}/setup?token=${token}`;
  log.warn(
    `Login: this install has no admin yet. Open ${url} to make one. The token works once, for 24 hours; a restart prints a new one.`,
  );
  return "token";
}
