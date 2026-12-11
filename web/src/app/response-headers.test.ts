import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCustomRoute } from "next/dist/server/lib/router-utils/filesystem";
import nextConfig from "../../next.config";

/**
 * The headers of next.config.ts for one path, resolved as Next does: every rule that matches the
 * path applies in order, and the last value of a key wins.
 */
async function headersFor(path: string): Promise<Record<string, string>> {
  const rules = (await nextConfig.headers?.()) ?? [];
  return Object.fromEntries(
    rules
      .filter((rule) => buildCustomRoute("header", rule).match(path))
      .flatMap((rule) => rule.headers.map(({ key, value }) => [key.toLowerCase(), value])),
  );
}

const DEFAULTS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
};

test("every path gets the default security headers", async () => {
  for (const path of [
    "/",
    "/icon.png",
    "/_next/static/chunks/main.js",
    "/api/health",
    "/project/1/traces/2",
    "/shared",
  ]) {
    assert.deepEqual(await headersFor(path), DEFAULTS, path);
  }
});

test("a share page adds its own headers to the defaults", async () => {
  for (const path of ["/share/health/token", "/share/health/token/report"]) {
    assert.deepEqual(
      await headersFor(path),
      {
        ...DEFAULTS,
        "x-robots-tag": "noindex, nofollow, noarchive",
        "referrer-policy": "no-referrer",
        "cache-control": "private, no-store",
      },
      path,
    );
  }
});

test("no response names the framework", () => {
  assert.equal(nextConfig.poweredByHeader, false);
});
