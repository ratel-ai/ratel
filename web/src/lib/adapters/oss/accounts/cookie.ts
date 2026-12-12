import type { Config } from "@/config";
import { SESSION_COOKIE } from "./routes";

/**
 * The session cookie: HTTP-only, sent on same-site requests and top-level navigations only, and
 * `Secure` when the install is served over https.
 */
export function sessionCookie(token: string, expires: Date, secure: boolean) {
  return {
    name: SESSION_COOKIE,
    value: token,
    httpOnly: true,
    sameSite: "lax" as const,
    secure,
    path: "/",
    expires,
  };
}

/** The same cookie, expired: what sign-out sets. */
export function clearedSessionCookie(secure: boolean) {
  return { ...sessionCookie("", new Date(0), secure), maxAge: 0 };
}

/** Whether the install's address is https, so the browser must send the cookie over TLS only. */
export function secureCookies(config: Pick<Config, "app">): boolean {
  const address = config.app.publicUrl || config.app.baseUrl;
  return address.startsWith("https://");
}
