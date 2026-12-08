import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import { OPEN_ROUTES, SESSION_COOKIE } from "./accounts/routes";
import { createProxy } from "./proxy";

const LIVE = "live-token";

function proxyWith({ setupPending = false, fails = false } = {}) {
  return createProxy({
    async sessionValid(token) {
      if (fails) throw new Error("db down");
      return token === LIVE;
    },
    async setupPending() {
      return setupPending;
    },
  });
}

function request(
  path: string,
  init: { method?: string; token?: string; action?: boolean; bearer?: boolean } = {},
) {
  const headers = new Headers();
  if (init.token) headers.set("cookie", `${SESSION_COOKIE}=${init.token}`);
  if (init.action) headers.set("next-action", "abc123");
  if (init.bearer) headers.set("authorization", "Bearer rtl_project_key");
  return new NextRequest(new URL(path, "http://localhost:3000"), {
    method: init.method ?? "GET",
    headers,
  });
}

/** `NextResponse.next()` marks the response with this header. */
const passed = (response: Response) => response.headers.get("x-middleware-next") === "1";

describe("the open-source proxy", () => {
  it("lets every open route through without a session, so keys keep working", async () => {
    const proxy = proxyWith();
    for (const prefix of OPEN_ROUTES) {
      for (const method of ["GET", "POST"]) {
        const response = await proxy(request(`${prefix}/anything`, { method, bearer: true }));
        assert.ok(passed(response), `${method} ${prefix}`);
        assert.ok(passed(await proxy(request(prefix, { method }))), `${method} ${prefix} bare`);
      }
    }
  });

  it("sends a console page to the login without a session, and back after it", async () => {
    const response = await proxyWith()(request("/project/p1/traces?q=1"));
    assert.equal(response.status, 307);
    assert.equal(
      response.headers.get("location"),
      "http://localhost:3000/login?next=%2Fproject%2Fp1%2Ftraces%3Fq%3D1",
    );
  });

  it("sends every page to the setup page while the install has no admin", async () => {
    const response = await proxyWith({ setupPending: true })(request("/"));
    assert.equal(response.headers.get("location"), "http://localhost:3000/setup");
  });

  it("answers 401 to a server action, a post or a console API call without a session", async () => {
    const proxy = proxyWith();
    for (const r of [
      request("/project/p1/settings", { method: "POST", action: true }),
      request("/project/p1/settings", { method: "POST" }),
      request("/api/projects/p1/models"),
      request("/api/projects/p1/models", { bearer: true }),
    ]) {
      const response = await proxy(r);
      assert.equal(response.status, 401, r.nextUrl.pathname);
    }
  });

  it("refuses a forged or expired cookie as it refuses none", async () => {
    const proxy = proxyWith();
    assert.equal((await proxy(request("/", { token: "forged" }))).status, 307);
    const action = request("/project/p1", { method: "POST", action: true, token: "forged" });
    assert.equal((await proxy(action)).status, 401);
  });

  it("lets a signed-in request through, pages and server actions alike", async () => {
    const proxy = proxyWith();
    assert.ok(passed(await proxy(request("/project/p1", { token: LIVE }))));
    const action = request("/project/p1", { method: "POST", action: true, token: LIVE });
    assert.ok(passed(await proxy(action)));
  });

  it("always serves the login and setup pages", async () => {
    const proxy = proxyWith({ setupPending: true });
    for (const path of ["/login", "/setup?token=x", "/logout"]) {
      assert.ok(passed(await proxy(request(path))), path);
    }
    assert.ok(passed(await proxy(request("/login", { method: "POST", action: true }))));
  });

  it("answers 503, and opens nothing, when the session check fails", async () => {
    const response = await proxyWith({ fails: true })(request("/project/p1"));
    assert.equal(response.status, 503);
  });
});
