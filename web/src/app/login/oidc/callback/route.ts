import { type NextRequest, NextResponse } from "next/server";
import { getConfig } from "@/config";
import { secureCookies, sessionCookie } from "@/lib/adapters/oss/accounts/cookie";
import { accountsDb, accountsDbConfigured } from "@/lib/adapters/oss/accounts/db";
import {
  completeSignIn,
  OIDC_COOKIE,
  type OidcRefusalReason,
  oidcRedirectUri,
  oidcSettings,
  signInIdentity,
} from "@/lib/adapters/oss/accounts/oidc";
import { createSession } from "@/lib/adapters/oss/accounts/store";
import { OSS_EDITION } from "@/lib/composition";
import { composition } from "@/lib/composition/ports";
import { requestRead } from "@/lib/contracts/request-read";

/** The sign-in page shows its own words for each reason; nothing from this URL reaches the page. */
const ERROR_CODES: Record<OidcRefusalReason, string> = {
  failed: "oidc",
  not_allowed: "oidc-not-allowed",
  no_admin: "oidc-no-admin",
};

/**
 * Where the OIDC provider sends the browser back (ADR-0027): checks the sign-in, starts a session
 * for the person's account (a new allowed person joins as a member), and goes to the next page.
 */
export async function GET(request: NextRequest) {
  // Answered per request: the build has no provider settings, and Cache Components would keep
  // the 404 it gets there for every install.
  await requestRead();
  const config = getConfig();
  const settings = oidcSettings(config);
  if (composition.edition !== OSS_EDITION || !settings) {
    return new NextResponse(null, { status: 404 });
  }
  const back = (reason: OidcRefusalReason) => {
    const response = NextResponse.redirect(
      new URL(`/login?error=${ERROR_CODES[reason]}`, request.url),
      303,
    );
    response.cookies.set({ name: OIDC_COOKIE, value: "", path: "/login/oidc", maxAge: 0 });
    return response;
  };
  if (!accountsDbConfigured()) return back("failed");

  const params = request.nextUrl.searchParams;
  const result = await completeSignIn(settings, {
    code: params.get("code"),
    state: params.get("state"),
    cookie: request.cookies.get(OIDC_COOKIE)?.value,
    redirectUri: oidcRedirectUri(config),
  });
  if (!result.ok) return back(result.reason);
  const signedIn = await signInIdentity(accountsDb(), settings, result.identity);
  if (!signedIn.ok) return back(signedIn.reason);

  const { token, expiresAt } = await createSession(accountsDb(), signedIn.account.id);
  const response = NextResponse.redirect(new URL(result.next, request.url), 303);
  response.cookies.set(sessionCookie(token, expiresAt, secureCookies(config)));
  response.cookies.set({ name: OIDC_COOKIE, value: "", path: "/login/oidc", maxAge: 0 });
  return response;
}
