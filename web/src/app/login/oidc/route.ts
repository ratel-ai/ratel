import { type NextRequest, NextResponse } from "next/server";
import { getConfig } from "@/config";
import { secureCookies } from "@/lib/adapters/oss/accounts/cookie";
import {
  beginSignIn,
  OIDC_COOKIE,
  OIDC_COOKIE_TTL_MS,
  oidcRedirectUri,
  oidcSettings,
} from "@/lib/adapters/oss/accounts/oidc";
import { OSS_EDITION } from "@/lib/composition";
import { composition } from "@/lib/composition/ports";
import { requestRead } from "@/lib/contracts/request-read";
import { redirectTo } from "@/lib/platform/http/redirect";

/**
 * Starts a sign-in with the OIDC provider (ADR-0027): keeps this sign-in's state in an HTTP-only
 * cookie and sends the browser to the provider. 404 when no provider is set, and in Cloud.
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
  try {
    const { url, cookie } = await beginSignIn(settings, {
      redirectUri: oidcRedirectUri(config),
      next: request.nextUrl.searchParams.get("next"),
    });
    const response = NextResponse.redirect(url, 302);
    response.cookies.set({
      name: OIDC_COOKIE,
      value: cookie,
      httpOnly: true,
      // Lax: the provider's redirect back is a top-level GET, which carries it.
      sameSite: "lax",
      secure: secureCookies(config),
      path: "/login/oidc",
      maxAge: OIDC_COOKIE_TTL_MS / 1000,
    });
    return response;
  } catch (error) {
    // biome-ignore lint/suspicious/noConsole: the reason goes to the operator's log
    console.warn(`Login: the OIDC provider could not be reached: ${String(error)}`);
    return redirectTo("/login?error=oidc", 303);
  }
}
