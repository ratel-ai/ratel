import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  crossSiteRequest,
  type GuardRequest,
  isOpenRoute,
  needsSession,
  refuse,
  safeNext,
} from "./routes";

const get = (pathname: string, search = ""): GuardRequest => ({
  pathname,
  search,
  method: "GET",
  serverAction: false,
});

describe("open routes", () => {
  for (const path of [
    "/v1/traces",
    "/v1/logs",
    "/v2/catalog",
    "/api/v1/events",
    "/api/v1/github/webhook",
    "/api/v2/catalog",
    "/api/mcp",
    "/api/health",
    "/api/integrations/slack/events",
    "/api/integrations/slack/link/callback",
    "/api/cron/drain",
    "/api/internal/keys/resolve",
    "/share/health/abc",
    "/init.sh",
  ]) {
    it(`${path} needs no session`, () => {
      assert.equal(isOpenRoute(path), true);
      assert.equal(needsSession({ pathname: path }), false);
    });
  }

  it("a prefix matches whole segments only", () => {
    assert.equal(isOpenRoute("/v10"), false);
    assert.equal(isOpenRoute("/api/mcpx"), false);
    assert.equal(isOpenRoute("/api/healthz"), false);
    assert.equal(isOpenRoute("/sharex"), false);
    assert.equal(isOpenRoute("/init.shx"), false);
  });

  it("the login pages, Next's files and the public files need no session", () => {
    for (const path of [
      "/login",
      "/setup",
      "/logout",
      "/demo",
      "/_next/static/a.js",
      "/icon.png",
      "/badgers/a.svg",
      "/badgers/tangled.png",
      "/agent/portrait.png",
    ]) {
      assert.equal(needsSession({ pathname: path }), false, path);
    }
  });

  // The two public folders hold images; a page put under those paths later stays behind the login.
  it("only images are public under /agent and /badgers", () => {
    for (const path of ["/agent", "/agent/settings", "/badgers", "/badgers/README.md"]) {
      assert.equal(needsSession({ pathname: path }), true, path);
    }
  });
});

describe("console routes", () => {
  for (const path of [
    "/",
    "/project/p1/traces",
    "/project/p1/catalogs/models/gpt-4.1",
    "/org/local/settings",
    "/onboarding",
    "/demos",
    "/report/health/p1",
    "/api/projects/p1/traces/summary",
    "/api/skills-catalog",
    "/api/github/setup",
    "/api/playground/rank",
  ]) {
    it(`${path} needs a session`, () => assert.equal(needsSession({ pathname: path }), true));
  }

  it("a page load without a session goes to the login, and back after it", () => {
    assert.deepEqual(refuse(get("/"), false), { kind: "redirect", to: "/login" });
    assert.deepEqual(refuse(get("/project/p1/traces", "?q=1"), false), {
      kind: "redirect",
      to: "/login?next=%2Fproject%2Fp1%2Ftraces%3Fq%3D1",
    });
  });

  it("goes to the setup page while the install has no account", () => {
    assert.deepEqual(refuse(get("/project/p1"), true), { kind: "redirect", to: "/setup" });
  });

  it("a server action, a post or an API call gets 401", () => {
    assert.deepEqual(refuse({ ...get("/project/p1"), method: "POST", serverAction: true }, false), {
      kind: "unauthorized",
    });
    assert.deepEqual(refuse({ ...get("/project/p1"), method: "POST" }, false), {
      kind: "unauthorized",
    });
    assert.deepEqual(refuse({ ...get("/project/p1"), serverAction: true }, false), {
      kind: "unauthorized",
    });
    assert.deepEqual(refuse(get("/api/projects/p1/models"), true), { kind: "unauthorized" });
  });
});

describe("safeNext", () => {
  it("keeps a path on this site", () => {
    assert.equal(safeNext("/project/p1?x=1"), "/project/p1?x=1");
  });
  it("refuses another origin, an empty value and the login itself", () => {
    for (const bad of [
      null,
      "",
      "https://evil.example",
      "//evil.example",
      "/\\evil.example",
      "/login",
    ]) {
      assert.equal(safeNext(bad), "/", String(bad));
    }
  });
  // A URL parser drops tabs and newlines and reads a backslash as a slash, so each of these is
  // "//evil.example" to a browser: another origin.
  it("refuses a path that a browser reads as another origin", () => {
    for (const bad of [
      "/\t/evil.example",
      "/\n/evil.example",
      "/\r/evil.example",
      "/\t\\evil.example",
      "/\\/evil.example",
      "/.//evil.example",
      "/x/..//evil.example",
    ]) {
      const safe = safeNext(bad);
      assert.equal(
        new URL(safe, "https://ratel.example/login").origin,
        "https://ratel.example",
        JSON.stringify(bad),
      );
      assert.equal(safe, "/", JSON.stringify(bad));
    }
  });
  it("refuses the login behind a query or dot segments", () => {
    for (const bad of ["/login?next=/x", "/x/../login", "/setup#a"]) {
      assert.equal(safeNext(bad), "/", bad);
    }
  });
  it("keeps the query and the fragment of a path on this site", () => {
    assert.equal(
      safeNext("/project/p1/traces?q=a%20b#turn-2"),
      "/project/p1/traces?q=a%20b#turn-2",
    );
  });
});

describe("crossSiteRequest", () => {
  it("is true only when the browser says another site sent it", () => {
    assert.equal(crossSiteRequest(new Headers({ "sec-fetch-site": "cross-site" })), true);
    for (const site of ["same-origin", "same-site", "none"]) {
      assert.equal(crossSiteRequest(new Headers({ "sec-fetch-site": site })), false, site);
    }
  });
  it("is false without the header: an old browser or a script signs out as before", () => {
    assert.equal(crossSiteRequest(new Headers()), false);
  });
});
