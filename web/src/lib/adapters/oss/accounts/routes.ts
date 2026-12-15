/**
 * Which requests the open-source login lets through without a session (ADR-0027). The SDK, MCP
 * and webhook routes authenticate themselves (a project API key, a signature, a shared secret),
 * so the login never stands in their way; every other page, route and server action needs a
 * signed-in account.
 */

/** The cookie that holds the session token. */
export const SESSION_COOKIE = "ratel_session";

/**
 * Open without a session: a prefix matches itself and everything under it. The first seven are
 * the contract with the integrations epic (RAT-1046); the rest carry their own credential.
 */
export const OPEN_ROUTES = [
  "/v1",
  "/v2",
  "/api/v1",
  "/api/v2",
  "/api/mcp",
  "/api/health",
  "/api/integrations/slack",
  // CRON_SECRET as a bearer.
  "/api/cron",
  // RATEL_INTERNAL_SECRET as a bearer.
  "/api/internal",
  // Shared Agent health pages: the link's token is the credential.
  "/share",
  // `ratel connect` for a machine without Node: the script holds no secret; the connect code it
  // sends to /api/v1/connect is the credential.
  "/init.sh",
] as const;

/**
 * The pages of the login itself, and Next's own files. `/demo` opens a one-time demo launch link
 * (`demo.ts`): its token is the credential.
 */
const LOGIN_ROUTES = [
  "/login",
  "/setup",
  "/join",
  "/demo",
  "/logout",
  "/maintenance",
  "/_next",
] as const;

const under = (pathname: string, prefix: string) =>
  pathname === prefix || pathname.startsWith(`${prefix}/`);

export function isOpenRoute(pathname: string): boolean {
  return OPEN_ROUTES.some((prefix) => under(pathname, prefix));
}

export function isLoginRoute(pathname: string): boolean {
  return LOGIN_ROUTES.some((prefix) => under(pathname, prefix));
}

/**
 * The files of web/public, named one by one: a guess from the path (a dot in the last segment)
 * would also open a console page whose id has a dot. A new public file is behind the login
 * until it is added here.
 */
const PUBLIC_FILES = ["/icon.png", "/og.png", "/favicon.ico", "/robots.txt"];

/** The folders of web/public that hold images: only an image file in them is public. */
const PUBLIC_IMAGE_FOLDERS = ["/agent/", "/badgers/"];
const IMAGE_FILE = /^[\w.-]+\.(png|svg|jpe?g|webp|gif)$/;

function isStaticFile(pathname: string): boolean {
  if (PUBLIC_FILES.includes(pathname)) return true;
  const folder = PUBLIC_IMAGE_FOLDERS.find((prefix) => pathname.startsWith(prefix));
  return folder !== undefined && IMAGE_FILE.test(pathname.slice(folder.length));
}

export type GuardRequest = {
  pathname: string;
  search: string;
  method: string;
  /** Whether the request calls a server action (Next sends a `Next-Action` header). */
  serverAction: boolean;
};

export type GuardDecision =
  | { kind: "pass" }
  | { kind: "redirect"; to: string }
  | { kind: "unauthorized" };

/** Whether the request needs a session at all: false for the open, login and static routes. */
export function needsSession(request: Pick<GuardRequest, "pathname">): boolean {
  const { pathname } = request;
  return !(isOpenRoute(pathname) || isLoginRoute(pathname) || isStaticFile(pathname));
}

/**
 * What to do with a request that needs a session and has none: a page load goes to the login
 * (or to the setup page while the install has no account); an API call, a form post or a server
 * action gets 401, since a redirect would hand it a page it cannot read.
 */
export function refuse(request: GuardRequest, setupPending: boolean): GuardDecision {
  const page =
    (request.method === "GET" || request.method === "HEAD") &&
    !request.serverAction &&
    !request.pathname.startsWith("/api/");
  if (!page) return { kind: "unauthorized" };
  if (setupPending) return { kind: "redirect", to: "/setup" };
  const back = `${request.pathname}${request.search}`;
  return {
    kind: "redirect",
    to: back === "/" ? "/login" : `/login?next=${encodeURIComponent(back)}`,
  };
}

/**
 * Whether the browser says another site sent this request (`Sec-Fetch-Site: cross-site`). A
 * missing header is not cross-site: old browsers and scripts do not send it. This needs no
 * public origin, so it holds behind a proxy that rewrites the host.
 */
export function crossSiteRequest(headers: Headers): boolean {
  return headers.get("sec-fetch-site") === "cross-site";
}

// Never fetched: only an origin to resolve a path against, as a browser would.
const THIS_SITE = "http://this-site.invalid";

/**
 * Where to go after the login: a path on this site only, never another origin. The value is
 * resolved the way a browser resolves a `Location`, not matched as text: a URL parser drops
 * tabs and newlines and reads a backslash as a slash, so "/\t/evil.example" is another origin.
 * The answer is the resolved path, so what was checked is what the browser gets.
 */
export function safeNext(next: string | null | undefined): string {
  if (!next?.startsWith("/")) return "/";
  let url: URL;
  try {
    url = new URL(next, THIS_SITE);
  } catch {
    return "/";
  }
  // "/.//evil.example" stays on this site but resolves to a path that starts with "//".
  if (url.origin !== THIS_SITE || url.pathname.startsWith("//")) return "/";
  if (isLoginRoute(url.pathname)) return "/";
  return `${url.pathname}${url.search}${url.hash}`;
}
