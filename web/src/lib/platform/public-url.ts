/**
 * The app's canonical public origin — always from the configuration, never a
 * hardcoded host. `app.publicUrl` (APP_PUBLIC_URL) is the explicit knob (set in `.env` locally
 * and on the ECS task's env in AWS, where it resolves to `https://<domain>`,
 * e.g. https://ratel.example.com). It falls back to localhost so a bare `next dev`
 * still produces working links.
 *
 * Server-only: reads the server's configuration, so call it in Server Components /
 * route handlers / server actions and pass the result down to client components
 * as a prop (the Settings and Embeddings pages already do).
 */

import { getConfig } from "@/config";
import { isLocalEnvironment } from "@/lib/platform/environment";

const DEFAULT_LOCAL = "http://localhost:3000";

/**
 * The origin with any trailing slash stripped, e.g. `https://ratel.example.com`.
 * Outside a local environment an unset `APP_PUBLIC_URL` throws instead of
 * falling back: a deployed invitation pointing at localhost fails silently,
 * a page that errors does not.
 */
export function publicBaseUrl(): string {
  const { app } = getConfig();
  // The open-source edition names its origin once, in BASE_URL (its image runs as production).
  const configured = app.publicUrl || (app.composition === "oss" ? app.baseUrl : undefined);
  if (!configured && !isLocalEnvironment()) {
    throw new Error("APP_PUBLIC_URL is not set: a deployed environment needs its public origin");
  }
  return (configured || DEFAULT_LOCAL).replace(/\/+$/, "");
}

/** An absolute URL under the public origin, e.g. `publicUrl("/v1/embeddings")`. */
export function publicUrl(path: string): string {
  const base = publicBaseUrl();
  return path.startsWith("/") ? `${base}${path}` : `${base}/${path}`;
}

/**
 * Whether a request's `Origin` header names this app. Checked against the
 * public origin, because behind the load balancer `req.url` carries the
 * container's own address (http://<task>:3000), never the domain the browser
 * used. The request URL's origin still counts, for `next dev` and previews.
 */
export function isOwnOrigin(origin: string, requestUrl: string): boolean {
  return origin === publicBaseUrl() || origin === new URL(requestUrl).origin;
}
