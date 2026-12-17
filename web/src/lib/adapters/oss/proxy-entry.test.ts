import assert from "node:assert/strict";
import { test } from "node:test";
import { tryToParsePath } from "next/dist/lib/try-to-parse-path";
import { config } from "./proxy-entry";

/** The paths that the proxy runs on, as Next compiles the matcher. */
const matches = (path: string) =>
  config.matcher.some((source) => {
    const { regexStr } = tryToParsePath(source);
    return regexStr !== undefined && new RegExp(regexStr).test(path);
  });

// Next holds up to 10 MB of each body that the proxy matches, and cuts the rest: an image tarball
// is larger. The upload route checks its own key, so it skips the proxy.
test("a bundle upload skips the proxy; the console, the API and the version routes do not", () => {
  assert.equal(
    matches("/api/v1/sandboxes/versions/8fc62b2e-e458-4b29-bd63-d2ec0e95cee7/bundle"),
    false,
  );
  for (const path of [
    "/",
    "/project/p1",
    "/api/mcp",
    "/api/v1/sandboxes/versions",
    "/api/v1/sandboxes/versions/8fc62b2e-e458-4b29-bd63-d2ec0e95cee7",
    "/api/v1/sandboxes/versions/8fc62b2e-e458-4b29-bd63-d2ec0e95cee7/finalize",
  ]) {
    assert.equal(matches(path), true, path);
  }
  assert.equal(matches("/_next/static/chunks/a.js"), false);
});
