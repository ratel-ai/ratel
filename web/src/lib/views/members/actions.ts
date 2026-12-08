import { getConfig } from "@/config";
import { accountsDb, accountsDbConfigured } from "@/lib/adapters/oss/accounts/db";
import {
  createInvite,
  type Invite,
  listInvites,
  removeAccount,
  revokeInvite,
  setRole,
} from "@/lib/adapters/oss/accounts/members";
import { type AccountsDb, listAccounts } from "@/lib/adapters/oss/accounts/store";
import { OSS_EDITION } from "@/lib/composition";
import { composition } from "@/lib/composition/ports";
import type { OrgRole } from "@/lib/contracts/session";

/**
 * The open-source edition's Members actions (ADR-0021, RTL-1999). The console's server actions
 * and the MCP operations call these, with the same check: only an organization admin, and never
 * a project key (a key is no person). The Cloud edition has its own Members page and never
 * reaches these.
 */

/** Who asks: their role in the organization (null for no person), and their account. */
export type MembersCaller = { role: OrgRole | null; accountId: string | null };

export type MembersDeps = {
  /** The accounts' database, or null when none is configured. */
  db(): AccountsDb | null;
  /** Whether this is the open-source edition, whose members these are. */
  openSource(): boolean;
  /** The install's address, where an invite link points. */
  baseUrl(): string;
  now(): Date;
};

export const defaultMembersDeps: MembersDeps = {
  db: () => (accountsDbConfigured() ? accountsDb() : null),
  openSource: () => composition.edition === OSS_EDITION,
  baseUrl: () => {
    const { app } = getConfig();
    return (app.publicUrl || app.baseUrl).replace(/\/+$/, "");
  },
  now: () => new Date(),
};

export type MembersRefusal = {
  ok: false;
  error: "forbidden" | "not_found" | "last_admin" | "unavailable" | "invalid";
  message: string;
};

export type Member = { id: string; name: string; email: string; role: OrgRole; you: boolean };

export const ADMIN_ONLY = "Only an organization admin manages members.";

function access(
  caller: MembersCaller,
  deps: MembersDeps,
): { ok: true; db: AccountsDb } | MembersRefusal {
  if (!deps.openSource()) {
    return { ok: false, error: "unavailable", message: "Members are managed by this edition." };
  }
  if (caller.role !== "admin") return { ok: false, error: "forbidden", message: ADMIN_ONLY };
  const db = deps.db();
  if (!db) return { ok: false, error: "unavailable", message: "The database is not configured." };
  return { ok: true, db };
}

const role = (value: unknown): OrgRole | null =>
  value === "admin" || value === "member" ? value : null;

/** Everyone in the organization, and the invite links that still work (never their tokens). */
export async function listMembers(
  caller: MembersCaller,
  deps: MembersDeps = defaultMembersDeps,
): Promise<{ ok: true; members: Member[]; invites: Invite[] } | MembersRefusal> {
  const allowed = access(caller, deps);
  if (!allowed.ok) return allowed;
  const [accounts, invites] = await Promise.all([
    listAccounts(allowed.db),
    listInvites(allowed.db, deps.now()),
  ]);
  return {
    ok: true,
    members: accounts.map((a) => ({
      id: a.id,
      name: a.name,
      email: a.email,
      role: a.role,
      you: a.id === caller.accountId,
    })),
    invites,
  };
}

/**
 * A single-use link that lets one person in with this role, for 7 days. The link is a secret,
 * shown once to the admin who made it: no MCP operation calls this (`PARITY`).
 */
export async function createMemberInvite(
  caller: MembersCaller,
  input: { role: unknown },
  deps: MembersDeps = defaultMembersDeps,
): Promise<{ ok: true; link: string; invite: Invite } | MembersRefusal> {
  const allowed = access(caller, deps);
  if (!allowed.ok) return allowed;
  const as = role(input.role);
  if (!as) return { ok: false, error: "invalid", message: "The role is admin or member." };
  const { token, ...invite } = await createInvite(
    allowed.db,
    { role: as, createdBy: caller.accountId },
    deps.now(),
  );
  return { ok: true, link: `${deps.baseUrl()}/join?token=${token}`, invite };
}

export async function revokeMemberInvite(
  caller: MembersCaller,
  input: { inviteId: string },
  deps: MembersDeps = defaultMembersDeps,
): Promise<{ ok: true } | MembersRefusal> {
  const allowed = access(caller, deps);
  if (!allowed.ok) return allowed;
  const result = await revokeInvite(allowed.db, input.inviteId);
  return result.ok ? result : { ok: false, error: "not_found", message: result.message };
}

/** Makes a member an admin or an admin a member; the last admin stays one. */
export async function changeMemberRole(
  caller: MembersCaller,
  input: { memberId: string; role: unknown },
  deps: MembersDeps = defaultMembersDeps,
): Promise<{ ok: true } | MembersRefusal> {
  const allowed = access(caller, deps);
  if (!allowed.ok) return allowed;
  const as = role(input.role);
  if (!as) return { ok: false, error: "invalid", message: "The role is admin or member." };
  const result = await setRole(allowed.db, input.memberId, as);
  return result.ok ? result : { ok: false, error: result.reason, message: result.message };
}

/** Removes a person and ends their sessions; the last admin stays. */
export async function removeMember(
  caller: MembersCaller,
  input: { memberId: string },
  deps: MembersDeps = defaultMembersDeps,
): Promise<{ ok: true } | MembersRefusal> {
  const allowed = access(caller, deps);
  if (!allowed.ok) return allowed;
  const result = await removeAccount(allowed.db, input.memberId);
  return result.ok ? result : { ok: false, error: result.reason, message: result.message };
}
