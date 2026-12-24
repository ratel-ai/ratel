import { and, eq, gt, lte, ne, sql } from "drizzle-orm";
import { DEMO_VISITOR_EMAIL, DEMO_VISITOR_EXTERNAL_ID, demoState } from "./demo-state";
import { tokenHash } from "./password";
import { localAccounts, localDemoLaunches } from "./schema";
import { type AccountsDb, createSession } from "./store";

/**
 * The demo launch link (ADR-0027, "Demo launch link"): `install.sh --demo` runs
 * `scripts/demo-link.sh`, which keeps a token's hash in `local_demo_launches` and prints a
 * `/demo?token=…` link. Opening it signs the browser in as the demo visitor, a member with no
 * password, while three things hold: `RATEL_DEMO_LAUNCH=1`, an admin exists, and every project is
 * a demo. A session of the visitor ends as soon as one of them stops holding (`store.ts`).
 */

export { DEMO_VISITOR_EMAIL, DEMO_VISITOR_EXTERNAL_ID } from "./demo-state";

/** How long a demo visitor's session lasts; a new link signs in again. */
export const DEMO_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/** No password matches it: `verifyPassword` refuses a hash that is not `scrypt$…`. */
const NO_PASSWORD = "disabled";

export type DemoLaunch =
  | { ok: true; session: string; expiresAt: Date; projectId: string }
  | { ok: false; reason: DemoRefusal; message: string };

export type DemoRefusal = "off" | "token" | "setup" | "no-demo" | "real-data";

const REFUSALS: Record<DemoRefusal, string> = {
  off: "Demo links are off on this install. Sign in instead.",
  token:
    "This demo link is used or expired. Run sh scripts/demo-link.sh in the install directory for a new one.",
  setup: "This install has no admin yet. Make one first, with the setup link in the log.",
  "no-demo":
    "The demo data is not loaded. Load it with: docker compose --profile demo run --rm demo",
  "real-data":
    "This install holds projects that are not demos, so the demo link stays closed. Sign in instead.",
};

/**
 * Uses a demo launch token, once, and starts the demo visitor's session. With links off, the token
 * stays unused; else a refused launch uses it too, so a link never works twice.
 */
export async function launchDemo(
  db: AccountsDb,
  input: { token: string; enabled: boolean },
  now = new Date(),
): Promise<DemoLaunch> {
  if (!input.enabled) return refused("off");
  const token = input.token.trim();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('local_demo_launches'))`);
    await tx.delete(localDemoLaunches).where(lte(localDemoLaunches.expiresAt, now));
    const used = token
      ? await tx
          .delete(localDemoLaunches)
          .where(
            and(
              eq(localDemoLaunches.tokenHash, tokenHash(token)),
              gt(localDemoLaunches.expiresAt, now),
            ),
          )
          .returning({ tokenHash: localDemoLaunches.tokenHash })
      : [];
    if (used.length === 0) return refused("token");
    if (!(await adminExists(tx))) return refused("setup");
    const state = await demoState(tx);
    if (state.realProjects) return refused("real-data");
    if (!state.demoProjectId) return refused("no-demo");
    const visitor = await demoVisitor(tx);
    const session = await createSession(tx, visitor, now, DEMO_SESSION_TTL_MS);
    return {
      ok: true,
      session: session.token,
      expiresAt: session.expiresAt,
      projectId: state.demoProjectId,
    };
  });
}

function refused(reason: DemoRefusal): DemoLaunch {
  return { ok: false, reason, message: REFUSALS[reason] };
}

async function adminExists(db: AccountsDb): Promise<boolean> {
  const [row] = await db
    .select({ id: localAccounts.id })
    .from(localAccounts)
    .where(
      and(eq(localAccounts.role, "admin"), ne(localAccounts.externalId, DEMO_VISITOR_EXTERNAL_ID)),
    )
    .limit(1);
  return row !== undefined;
}

/** The demo visitor's account id, made on the first launch. A launch puts it back to member. */
async function demoVisitor(db: AccountsDb): Promise<string> {
  const [row] = await db
    .insert(localAccounts)
    .values({
      externalId: DEMO_VISITOR_EXTERNAL_ID,
      email: DEMO_VISITOR_EMAIL,
      name: "Demo visitor",
      passwordHash: NO_PASSWORD,
      role: "member",
    })
    .onConflictDoUpdate({
      target: localAccounts.externalId,
      set: { role: "member", passwordHash: NO_PASSWORD },
    })
    .returning({ id: localAccounts.id });
  if (!row) throw new Error("the demo visitor was not made");
  return row.id;
}
