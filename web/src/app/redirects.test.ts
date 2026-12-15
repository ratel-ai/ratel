import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import * as oidcCallback from "@/app/login/oidc/callback/route";
import * as oidcStart from "@/app/login/oidc/route";
import * as logout from "@/app/logout/route";
import { resetConfigForTests } from "@/config";

/**
 * Behind the load balancer Next builds `request.url` from the container's own address, never the
 * domain the browser used. A redirect resolved against it sends the browser to that address.
 */
const INTERNAL = "http://internal-host:3000";

const OIDC_ENV = {
  RATEL_OIDC_ISSUER: "http://127.0.0.1:9/unreachable",
  RATEL_OIDC_CLIENT_ID: "console",
  RATEL_OIDC_CLIENT_SECRET: "secret",
  RATEL_OIDC_ALLOWED_DOMAINS: "example.com",
};

describe("a redirect of a route handler behind a proxy", () => {
  const saved = new Map<string, string | undefined>();
  beforeEach(() => {
    for (const [key, value] of Object.entries(OIDC_ENV)) {
      saved.set(key, process.env[key]);
      process.env[key] = value;
    }
    resetConfigForTests();
  });
  afterEach(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetConfigForTests();
  });

  it("sign-out goes to the sign-in page on the browser's origin", async () => {
    const response = await logout.POST(
      new NextRequest(`${INTERNAL}/logout`, {
        method: "POST",
        headers: { "sec-fetch-site": "same-origin" },
      }),
    );
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/login");
  });

  it("a sign-in whose provider is down goes back to the sign-in page on the browser's origin", async () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      const response = await oidcStart.GET(new NextRequest(`${INTERNAL}/login/oidc`));
      assert.equal(response.status, 303);
      assert.equal(response.headers.get("location"), "/login?error=oidc");
    } finally {
      console.warn = warn;
    }
  });

  it("a refused sign-in goes back to the sign-in page on the browser's origin", async () => {
    const response = await oidcCallback.GET(
      new NextRequest(`${INTERNAL}/login/oidc/callback?code=c&state=s`),
    );
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/login?error=oidc");
  });
});

/**
 * The routes above stand for every route handler: none may resolve a redirect against the
 * request's own URL. The proxy may, because Next makes a proxy redirect to its own host relative.
 */
it("no route handler resolves a redirect against the request's URL", () => {
  const root = import.meta.dirname;
  const offenders = sourceFiles(root).filter((file) =>
    /redirect\([^;]*new URL\([^;]*\b(request|req)\.url/s.test(readFileSync(file, "utf8")),
  );
  assert.deepEqual(
    offenders.map((file) => relative(root, file)),
    [],
  );
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !entry.name.includes(".test.") ? [path] : [];
  });
}
