import { type NextRequest, NextResponse } from "next/server";
import { getConfig } from "@/config";
import { clearedSessionCookie, secureCookies } from "@/lib/adapters/oss/accounts/cookie";
import { accountsDb, accountsDbConfigured } from "@/lib/adapters/oss/accounts/db";
import { crossSiteRequest, SESSION_COOKIE } from "@/lib/adapters/oss/accounts/routes";
import { deleteSession } from "@/lib/adapters/oss/accounts/store";
import { OSS_EDITION } from "@/lib/composition";
import { composition } from "@/lib/composition/ports";
import { redirectTo } from "@/lib/platform/http/redirect";

/**
 * Sign-out of the open-source console (ADR-0027): ends the session in the database, clears the
 * cookie and goes to the sign-in. POST only, so a link or an image on another site cannot sign
 * anyone out. A form on another site could still post here and get the cookie cleared, so a
 * request the browser marks cross-site is refused.
 */
export async function POST(request: NextRequest) {
  if (composition.edition !== OSS_EDITION) return new NextResponse(null, { status: 404 });
  if (crossSiteRequest(request.headers)) return new NextResponse(null, { status: 403 });
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  if (token && accountsDbConfigured()) await deleteSession(accountsDb(), token);
  const response = redirectTo("/login", 303);
  response.cookies.set(clearedSessionCookie(secureCookies(getConfig())));
  return response;
}
