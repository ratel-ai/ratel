import { NextResponse } from "next/server";

/** The redirect statuses a route handler uses. */
export type RedirectStatus = 302 | 303 | 307 | 308;

/**
 * A redirect of a route handler to a path on this site, with a relative `Location`. The browser
 * resolves it against the URL it asked for, so it stays on the public origin.
 *
 * Never `new URL(path, request.url)`: behind a proxy or a load balancer Next builds `request.url`
 * from the container's own address (`http://internal-host:3000`), and the browser follows the
 * redirect there. Next makes only the proxy's redirects relative, never a route handler's.
 *
 * A `NextResponse`, so the route can set cookies on it. The path is checked the way a browser
 * reads it: a target that names another origin is a bug of the caller, and it throws.
 */
export function redirectTo(path: string, status: RedirectStatus): NextResponse {
  if (!isSitePath(path)) throw new Error(`A redirect goes to a path on this site, not "${path}"`);
  return new NextResponse(null, { status, headers: { Location: path } });
}

// Never fetched: only an origin to resolve a path against, as a browser would.
const THIS_SITE = "http://this-site.invalid";

function isSitePath(path: string): boolean {
  if (!path.startsWith("/")) return false;
  return URL.canParse(path, THIS_SITE) && new URL(path, THIS_SITE).origin === THIS_SITE;
}
