import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

/**
 * Cache Components prerenders a GET route up to its first request read. Both routes answer 404
 * with no provider set, which is the case at build: without the read first, the build keeps that
 * 404 and a configured install can never sign in with its provider.
 */
for (const route of ["route.ts", join("callback", "route.ts")]) {
  test(`login/oidc/${route} waits for a request before it reads the configuration`, () => {
    const source = readFileSync(join(import.meta.dirname, route), "utf8");
    const body = source.slice(source.indexOf("export async function GET("));
    const read = body.indexOf("await requestRead();");
    assert.ok(read > 0, "the route calls requestRead()");
    assert.ok(read < body.indexOf("getConfig()"), "before the configuration is read");
  });
}
