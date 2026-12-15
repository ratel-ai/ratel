import assert from "node:assert/strict";
import { test } from "node:test";
import { problemsHref } from "./paths";

test("a link carries only what differs from the default", () => {
  assert.equal(problemsHref("p1"), "/project/p1/health/session-issues");
  assert.equal(
    problemsHref("p1", { sort: "sessions", dir: "asc", days: 30 }),
    "/project/p1/health/session-issues?sort=sessions&dir=asc&days=30",
  );
  assert.equal(
    problemsHref("p1", { kind: "error_burst", sort: "times" }),
    "/project/p1/health/session-issues?kind=error_burst&sort=times",
  );
  assert.equal(
    problemsHref("p1", { group: "outages", sort: "sessions" }),
    "/project/p1/health/session-issues?group=outages&sort=sessions",
  );
});
