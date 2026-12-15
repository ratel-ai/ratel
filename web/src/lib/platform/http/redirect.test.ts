import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { redirectTo } from "./redirect";

describe("redirectTo", () => {
  it("answers a relative Location, so the browser stays on the origin it used", () => {
    const response = redirectTo("/project/p1/evals?new=1", 307);
    assert.equal(response.status, 307);
    assert.equal(response.headers.get("location"), "/project/p1/evals?new=1");
  });

  it("keeps the cookies a route sets on it", () => {
    const response = redirectTo("/login", 303);
    response.cookies.set({ name: "session", value: "", path: "/", maxAge: 0 });
    assert.match(response.headers.get("set-cookie") ?? "", /^session=;/);
  });

  it("refuses a target that a browser reads as another origin", () => {
    for (const target of ["https://other.example/x", "//other.example/x", "/\\other.example", ""]) {
      assert.throws(() => redirectTo(target, 303), /path on this site/, target);
    }
  });
});
