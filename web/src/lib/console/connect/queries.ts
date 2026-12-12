import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import {
  type ConnectGrant,
  type ConnectGrantKind,
  connectGrants,
  type NewConnectGrant,
} from "./schema";

type Db = ReturnType<typeof getDb>;

export async function insertConnectGrant(
  input: NewConnectGrant,
  db: Db = getDb(),
): Promise<ConnectGrant> {
  const [row] = await db.insert(connectGrants).values(input).returning();
  return row;
}

export async function findConnectGrantBySecret(
  secretHash: string,
  kind: ConnectGrantKind,
  db: Db = getDb(),
): Promise<ConnectGrant | null> {
  const [row] = await db
    .select()
    .from(connectGrants)
    .where(and(eq(connectGrants.secretHash, secretHash), eq(connectGrants.kind, kind)))
    .limit(1);
  return row ?? null;
}

/**
 * The single-use lock: marks the grant used, in one statement, only while it is still good (a
 * pending code, or an approved device, not expired). Two claims race to one winner; the loser
 * gets null.
 */
export async function lockConnectGrant(
  secretHash: string,
  kind: ConnectGrantKind,
  input: { now: Date; usedFrom: string; host: string | null },
  db: Db = getDb(),
): Promise<ConnectGrant | null> {
  const ready = kind === "code" ? "pending" : "approved";
  const [row] = await db
    .update(connectGrants)
    .set({
      status: "used",
      usedAt: input.now,
      usedFrom: input.usedFrom,
      host: sql`coalesce(${connectGrants.host}, ${input.host})`,
    })
    .where(
      and(
        eq(connectGrants.secretHash, secretHash),
        eq(connectGrants.kind, kind),
        eq(connectGrants.status, ready),
        gt(connectGrants.expiresAt, input.now),
      ),
    )
    .returning();
  return row ?? null;
}

/** Undo a lock whose key could not be issued, so the code or device can be tried again. */
export async function releaseConnectGrant(grant: ConnectGrant, db: Db = getDb()): Promise<void> {
  await db
    .update(connectGrants)
    .set({
      status: grant.kind === "code" ? "pending" : "approved",
      usedAt: null,
      usedFrom: null,
    })
    .where(and(eq(connectGrants.id, grant.id), eq(connectGrants.status, "used")));
}

export async function recordConnectKey(
  grantId: string,
  apiKeyId: string,
  db: Db = getDb(),
): Promise<void> {
  await db.update(connectGrants).set({ apiKeyId }).where(eq(connectGrants.id, grantId));
}

/** The device request a person is about to decide: pending, not expired, newest first. */
export async function findPendingDevice(
  userCode: string,
  now: Date,
  db: Db = getDb(),
): Promise<ConnectGrant | null> {
  const [row] = await db
    .select()
    .from(connectGrants)
    .where(
      and(
        eq(connectGrants.kind, "device"),
        eq(connectGrants.userCode, userCode),
        eq(connectGrants.status, "pending"),
        gt(connectGrants.expiresAt, now),
      ),
    )
    .orderBy(desc(connectGrants.createdAt))
    .limit(1);
  return row ?? null;
}

/** Approve (with its project) or deny a pending device, once. */
export async function decideDevice(
  id: string,
  decision:
    | { status: "approved"; projectId: string; decidedBy: string }
    | { status: "denied"; decidedBy: string },
  now: Date,
  db: Db = getDb(),
): Promise<ConnectGrant | null> {
  const [row] = await db
    .update(connectGrants)
    .set({
      status: decision.status,
      projectId: decision.status === "approved" ? decision.projectId : null,
      decidedBy: decision.decidedBy,
      decidedAt: now,
    })
    .where(
      and(
        eq(connectGrants.id, id),
        eq(connectGrants.kind, "device"),
        eq(connectGrants.status, "pending"),
        gt(connectGrants.expiresAt, now),
      ),
    )
    .returning();
  return row ?? null;
}

export type ConnectOrigin = {
  apiKeyId: string;
  kind: ConnectGrantKind;
  host: string | null;
  usedAt: Date | null;
  usedFrom: string | null;
};

/** How each of these keys was made, for the ones `ratel connect` issued. */
export async function connectOriginsForKeys(
  apiKeyIds: readonly string[],
  db: Db = getDb(),
): Promise<ConnectOrigin[]> {
  if (apiKeyIds.length === 0) return [];
  const rows = await db
    .select({
      apiKeyId: connectGrants.apiKeyId,
      kind: connectGrants.kind,
      host: connectGrants.host,
      usedAt: connectGrants.usedAt,
      usedFrom: connectGrants.usedFrom,
    })
    .from(connectGrants)
    .where(inArray(connectGrants.apiKeyId, [...apiKeyIds]));
  return rows.flatMap((row) => (row.apiKeyId ? [{ ...row, apiKeyId: row.apiKeyId }] : []));
}
