import { type NextRequest, NextResponse } from "next/server";
import { getConfig } from "@/config";
import { accountsDb, accountsDbConfigured } from "./accounts/db";
import { needsSession, refuse, SESSION_COOKIE } from "./accounts/routes";
import { countAccounts, sessionAccount } from "./accounts/store";

/**
 * The open-source edition's proxy (ADR-0027): every console page, route and server action needs a
 * signed-in account; the SDK, MCP and webhook routes (`OPEN_ROUTES`) pass as before and check
 * their own credential. `scripts/link-ee.mjs` puts it at web/src/proxy.ts when ee/src is absent;
 * the Cloud edition ships its own proxy there instead, so this file never runs in Cloud.
 */
export type ProxyDeps = {
  /** Whether a session token is live. */
  sessionValid(token: string | undefined): Promise<boolean>;
  /** Whether the install has no account yet, so the setup page is next. */
  setupPending(): Promise<boolean>;
};

const defaultDeps: ProxyDeps = {
  async sessionValid(token) {
    if (!token || !accountsDbConfigured()) return false;
    const demoLaunch = getConfig().login.demoLaunch === true;
    return (await sessionAccount(accountsDb(), token, new Date(), demoLaunch)) !== null;
  },
  async setupPending() {
    if (!accountsDbConfigured()) return false;
    return (await countAccounts(accountsDb())) === 0;
  },
};

export function createProxy(deps: ProxyDeps) {
  return async function proxy(request: NextRequest): Promise<NextResponse> {
    const { pathname, search } = request.nextUrl;
    if (!needsSession({ pathname })) return NextResponse.next();
    try {
      if (await deps.sessionValid(request.cookies.get(SESSION_COOKIE)?.value)) {
        return NextResponse.next();
      }
      const decision = refuse(
        {
          pathname,
          search,
          method: request.method,
          serverAction: request.headers.has("next-action"),
        },
        await deps.setupPending(),
      );
      if (decision.kind === "redirect") {
        return NextResponse.redirect(new URL(decision.to, request.url));
      }
      return NextResponse.json(
        { error: "unauthorized", message: "Sign in to the Ratel console first." },
        { status: 401 },
      );
    } catch (error) {
      // biome-ignore lint/suspicious/noConsole: the platform logger is a higher layer (ADR-0004)
      console.error("login: the session check failed", error);
      return NextResponse.json(
        { error: "unavailable", message: "The login could not reach the database." },
        { status: 503 },
      );
    }
  };
}

export const proxy = createProxy(defaultDeps);
