import { cookies } from "next/headers";
import { type Config, getConfig } from "@/config";
import type { Organization, Session, SessionPort, SessionUser } from "@/lib/contracts/session";
import { accountsDb, accountsDbConfigured } from "./accounts/db";
import { DEMO_VISITOR_EXTERNAL_ID, demoOpen } from "./accounts/demo-state";
import { SESSION_COOKIE } from "./accounts/routes";
import {
  type Account,
  type AccountsDb,
  countAccounts,
  findAccountByExternalId,
  sessionAccount,
} from "./accounts/store";

/**
 * The open-source edition has one organization and named accounts in it, each an admin or a
 * member, who sign in with an email and a password (ADR-0027). The accounts and their sessions
 * are this adapter's tables (`accounts/schema.ts`); the core reads none of them.
 */

/** Every project of this edition belongs to it. Never change it: projects are keyed on it. */
export const LOCAL_ORGANIZATION_ID = "00000000-0000-4000-8000-000000000001";

/** `app.organizationName` (RATEL_ORG_NAME) names it, validated at boot (`deployment-config.ts`); the slug never moves. */
export function localOrganization(config: Pick<Config, "app"> = getConfig()): Organization {
  return {
    id: LOCAL_ORGANIZATION_ID,
    name: config.app.organizationName || "Local operator",
    slug: "local",
  };
}

export function accountUser(account: Account): SessionUser {
  return {
    id: account.id,
    externalId: account.externalId,
    email: account.email,
    name: account.name,
    username: account.email,
    avatarUrl: null,
  };
}

export type OssSessionDeps = {
  /** The accounts' database, or null when none is configured. */
  db(): AccountsDb | null;
  /** The session cookie of this request, or null outside a request. */
  token(): Promise<string | null>;
  /**
   * Whether demo launch links are on (`RATEL_DEMO_LAUNCH`), so the demo visitor counts as a person
   * (`accounts/demo.ts`). Absent: off.
   */
  demoLaunch?(): boolean;
  organization(): Organization;
};

async function requestToken(): Promise<string | null> {
  try {
    return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
  } catch {
    // Outside a request (a job, a script): nobody is signed in.
    return null;
  }
}

export function createOssSession(deps: OssSessionDeps): SessionPort {
  const demoLaunch = () => deps.demoLaunch?.() === true;
  const member = async (organizationId: string, externalId: string) => {
    const db = deps.db();
    if (!db || organizationId !== LOCAL_ORGANIZATION_ID) return null;
    const account = await findAccountByExternalId(db, externalId);
    // Work with no session (an agent's background run) reaches the demo visitor only while a
    // session of it would count: never once the install holds real projects.
    if (account?.externalId === DEMO_VISITOR_EXTERNAL_ID) {
      return (await demoOpen(db, demoLaunch())) ? { ...account, role: "member" as const } : null;
    }
    return account;
  };
  return {
    async resolveSession(): Promise<Session | null> {
      const db = deps.db();
      if (!db) return null;
      const account = await sessionAccount(db, await deps.token(), new Date(), demoLaunch());
      if (!account) return null;
      const organization = deps.organization();
      return {
        user: accountUser(account),
        organization,
        role: account.role,
        memberships: [{ organization, role: account.role }],
      };
    },
    async getOrganization(id) {
      return id === LOCAL_ORGANIZATION_ID ? deps.organization() : null;
    },
    async countMembers(organizationId) {
      const db = deps.db();
      if (!db || organizationId !== LOCAL_ORGANIZATION_ID) return 0;
      return countAccounts(db);
    },
    async memberEmail(organizationId, externalId) {
      return (await member(organizationId, externalId))?.email ?? null;
    },
    // No `keysActAsAdmin`: a project key is no person, and the install has members now, so no key
    // acts as an organization admin over MCP (ADR-0027). An admin does those actions in the console.
    async userMemberships(userId) {
      const account = await member(LOCAL_ORGANIZATION_ID, userId);
      return account ? [{ organization: deps.organization(), role: account.role }] : [];
    },
    // The demo visitor is read-only: the core refuses it what it refuses a support session
    // (credentials, deletes, runs that cost). No query while demo links are off.
    async actingAs() {
      if (!demoLaunch()) return null;
      const db = deps.db();
      if (!db) return null;
      const account = await sessionAccount(db, await deps.token(), new Date(), true);
      return account?.externalId === DEMO_VISITOR_EXTERNAL_ID
        ? { kind: "demo", targetId: account.id, readOnly: true }
        : null;
    },
  };
}

export const ossSession: SessionPort = createOssSession({
  db: () => (accountsDbConfigured() ? accountsDb() : null),
  token: requestToken,
  demoLaunch: () => getConfig().login.demoLaunch === true,
  organization: () => localOrganization(),
});
