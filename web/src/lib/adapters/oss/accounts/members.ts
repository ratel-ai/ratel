import { and, count, eq, gt, sql } from "drizzle-orm";
import type { OrgRole } from "@/lib/contracts/session";
import { DEMO_VISITOR_EXTERNAL_ID } from "./demo-state";
import { newToken, tokenHash } from "./password";
import { localAccounts, localInvites } from "./schema";
import {
  type Account,
  type AccountsDb,
  accountProblem,
  createAccount,
  findAccount,
  normalizeEmail,
} from "./store";

/**
 * The open-source edition's members (ADR-0027, RTL-1999): invites by a single-use link, roles, and
 * removing a person. The last admin can be neither removed nor made a member, so the install
 * always has someone who can manage it.
 */

/** How long an invite link works. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type Invite = { id: string; role: OrgRole; createdAt: Date; expiresAt: Date };

export type MemberChange =
  | { ok: true }
  | { ok: false; reason: "not_found" | "last_admin" | "invalid"; message: string };

const LAST_ADMIN: MemberChange = {
  ok: false,
  reason: "last_admin",
  message: "The install needs an admin: make another person admin first.",
};
const NO_MEMBER: MemberChange = { ok: false, reason: "not_found", message: "No such member." };
const DEMO_VISITOR: MemberChange = {
  ok: false,
  reason: "invalid",
  message: "The demo visitor stays a member. Remove it to end its sessions.",
};

const asRole = (role: string): OrgRole => (role === "admin" ? "admin" : "member");

/** A new invite: the token goes in the link, once; the table keeps its hash. */
export async function createInvite(
  db: AccountsDb,
  input: { role: OrgRole; createdBy: string | null },
  now = new Date(),
): Promise<Invite & { token: string }> {
  const token = newToken();
  const [row] = await db
    .insert(localInvites)
    .values({
      tokenHash: tokenHash(token),
      role: input.role,
      createdBy: input.createdBy,
      expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
    })
    .returning();
  if (!row) throw new Error("the invite was not created");
  return {
    id: row.id,
    role: asRole(row.role),
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    token,
  };
}

/** The invites that still work, newest first. Never their tokens. */
export async function listInvites(db: AccountsDb, now = new Date()): Promise<Invite[]> {
  const rows = await db
    .select({
      id: localInvites.id,
      role: localInvites.role,
      createdAt: localInvites.createdAt,
      expiresAt: localInvites.expiresAt,
    })
    .from(localInvites)
    .where(gt(localInvites.expiresAt, now))
    .orderBy(sql`${localInvites.createdAt} desc`);
  return rows.map((row) => ({ ...row, role: asRole(row.role) }));
}

export async function revokeInvite(db: AccountsDb, id: string): Promise<MemberChange> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NO_MEMBER;
  const gone = await db
    .delete(localInvites)
    .where(eq(localInvites.id, id))
    .returning({ id: localInvites.id });
  return gone.length
    ? { ok: true }
    : { ok: false, reason: "not_found", message: "No such invite." };
}

/** Whether an invite token still works, without using it: the join page asks before the form. */
export async function inviteValid(db: AccountsDb, token: string, now = new Date()) {
  const [row] = await db
    .select({ role: localInvites.role })
    .from(localInvites)
    .where(and(eq(localInvites.tokenHash, tokenHash(token)), gt(localInvites.expiresAt, now)));
  return row ? asRole(row.role) : null;
}

export type JoinResult =
  | { ok: true; account: Account }
  | { ok: false; reason: "invalid" | "token" | "taken"; message: string };

/**
 * A new person joins with an invite token, once: the token is deleted in the same transaction
 * that makes the account, so a second use fails.
 */
export async function acceptInvite(
  db: AccountsDb,
  input: { token: string; email: string; name: string; password: string },
  now = new Date(),
): Promise<JoinResult> {
  const problem = accountProblem(input);
  if (problem) return { ok: false, reason: "invalid", message: problem };
  return db
    .transaction(async (tx): Promise<JoinResult> => {
      const [used] = await tx
        .delete(localInvites)
        .where(
          and(
            eq(localInvites.tokenHash, tokenHash(input.token.trim())),
            gt(localInvites.expiresAt, now),
          ),
        )
        .returning({ role: localInvites.role });
      if (!used) {
        return {
          ok: false,
          reason: "token",
          message: "This invite link is used or expired. Ask an admin for a new one.",
        };
      }
      const [taken] = await tx
        .select({ id: localAccounts.id })
        .from(localAccounts)
        .where(eq(localAccounts.email, normalizeEmail(input.email)));
      if (taken) {
        // Throw, so the transaction rolls back and the invite still works for another email.
        throw new EmailTaken();
      }
      return { ok: true, account: await createAccount(tx, { ...input, role: asRole(used.role) }) };
    })
    .catch((error: unknown) => {
      // Two joins with one email at once both pass the check above; the unique index stops the
      // second, and the invite it used is kept by the rollback.
      if (error instanceof EmailTaken || isUniqueViolation(error)) {
        return {
          ok: false as const,
          reason: "taken" as const,
          message: "An account with this email exists. Sign in instead.",
        };
      }
      throw error;
    });
}

class EmailTaken extends Error {}

/**
 * Postgres's unique violation (23505), on the error or on drizzle's `cause`. Kept here: an adapter
 * may not import the platform layer (`scripts/check-layers.mjs`).
 */
function isUniqueViolation(error: unknown): boolean {
  const code = (e: unknown) => (e && typeof e === "object" ? (e as { code?: unknown }).code : null);
  const cause = error && typeof error === "object" ? (error as { cause?: unknown }).cause : null;
  return code(error) === "23505" || code(cause) === "23505";
}

async function adminCount(db: AccountsDb): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(localAccounts)
    .where(eq(localAccounts.role, "admin"));
  return Number(row?.n ?? 0);
}

/** Serializes the changes that could leave the install without an admin. */
async function lockAdmins(db: AccountsDb) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext('local_accounts_admins'))`);
}

/** Makes a person an admin or a member; refuses to demote the last admin. */
export async function setRole(
  db: AccountsDb,
  accountId: string,
  role: OrgRole,
): Promise<MemberChange> {
  return db.transaction(async (tx) => {
    await lockAdmins(tx);
    const account = await findAccount(tx, accountId);
    if (!account) return NO_MEMBER;
    if (account.externalId === DEMO_VISITOR_EXTERNAL_ID && role === "admin") return DEMO_VISITOR;
    if (account.role === "admin" && role === "member" && (await adminCount(tx)) <= 1) {
      return LAST_ADMIN;
    }
    await tx.update(localAccounts).set({ role }).where(eq(localAccounts.id, accountId));
    // A member cannot make admins, so the admin links they made while an admin stop working.
    if (role === "member") {
      await tx
        .delete(localInvites)
        .where(and(eq(localInvites.createdBy, accountId), eq(localInvites.role, "admin")));
    }
    return { ok: true };
  });
}

/**
 * Removes a person and signs them out everywhere; refuses to remove the last admin. The invites
 * they made end too, so a removed person cannot come back with a link they kept.
 */
export async function removeAccount(db: AccountsDb, accountId: string): Promise<MemberChange> {
  return db.transaction(async (tx) => {
    await lockAdmins(tx);
    const account = await findAccount(tx, accountId);
    if (!account) return NO_MEMBER;
    if (account.role === "admin" && (await adminCount(tx)) <= 1) return LAST_ADMIN;
    await tx.delete(localInvites).where(eq(localInvites.createdBy, accountId));
    // Their sessions go with them (on delete cascade).
    await tx.delete(localAccounts).where(eq(localAccounts.id, accountId));
    return { ok: true };
  });
}
