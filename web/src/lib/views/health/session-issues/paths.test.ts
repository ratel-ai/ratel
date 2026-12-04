import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_PROBLEMS_QUERY,
  PROBLEM_SORTS,
  PROBLEM_VIEWS,
  parseProblemsQuery,
  problemsHref,
} from "./paths";

test("a bare URL is the issues list, worst first, on the default window", () => {
  assert.deepEqual(parseProblemsQuery({}, 90), {
    view: "issues",
    sort: "share",
    dir: "desc",
    group: null,
    kind: null,
    days: 7,
  });
  assert.deepEqual(parseProblemsQuery({}, 90), DEFAULT_PROBLEMS_QUERY);
  assert.equal(problemsHref("p 1"), "/project/p%201/health/session-issues");
  assert.equal(problemsHref("p1", DEFAULT_PROBLEMS_QUERY), "/project/p1/health/session-issues");
});

test("the URL names the list, its order, the group or kind and the window", () => {
  // The Errors list was taken out: a link to it opens the issues, keeping its window.
  assert.deepEqual(
    parseProblemsQuery({ view: "errors", sort: "not_recovered", dir: "asc", days: "30" }, 90),
    { ...DEFAULT_PROBLEMS_QUERY, dir: "asc", days: 30 },
  );
  assert.deepEqual(parseProblemsQuery({ view: ["issues", "errors"], sort: " sessions " }, 90), {
    view: "issues",
    sort: "sessions",
    dir: "desc",
    group: null,
    kind: null,
    days: 7,
  });
  assert.equal(
    parseProblemsQuery({ group: "tool_choice" }, 90).group,
    "tools",
    "the old name of the tool group still opens it",
  );
  assert.equal(
    parseProblemsQuery({ group: "loops" }, 90).group,
    "repeated_work",
    "Loops was split; its old links open Repeated work",
  );
  assert.deepEqual(parseProblemsQuery({ group: "latency", sort: "cost" }, 90), {
    view: "issues",
    sort: "share",
    dir: "desc",
    group: "latency",
    kind: null,
    days: 7,
  });
  assert.deepEqual(parseProblemsQuery({ kind: "slow_call", sort: "times" }, 90), {
    view: "issues",
    sort: "times",
    dir: "desc",
    group: null,
    kind: "slow_call",
    days: 7,
  });
});

test("what the URL gets wrong reads as the default", () => {
  // A sort of another list, a direction and a kind nobody knows, a window over the plan's.
  assert.deepEqual(
    parseProblemsQuery({ sort: "severity", dir: "up", kind: "typo", days: "90" }, 30),
    { ...DEFAULT_PROBLEMS_QUERY, days: 30 },
  );
  assert.deepEqual(
    parseProblemsQuery({ view: "everything", kind: "typo", group: "typo", days: "12" }, 90),
    DEFAULT_PROBLEMS_QUERY,
  );
  assert.equal(
    parseProblemsQuery({ view: "errors", group: "outages" }, 90).group,
    "outages",
    "an old Errors link with a group opens that group",
  );
  // The Sessions list was taken out: a link to it opens the issues, in the window it asked for.
  assert.deepEqual(parseProblemsQuery({ view: "sessions", sort: "started", days: "30" }, 90), {
    ...DEFAULT_PROBLEMS_QUERY,
    days: 30,
  });
});

test("a link carries only what differs from the default, and reads back as it was written", () => {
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

  for (const view of PROBLEM_VIEWS) {
    for (const sort of PROBLEM_SORTS[view]) {
      for (const dir of ["asc", "desc"] as const) {
        const query = {
          view,
          sort,
          dir,
          group: "repeated_work" as const,
          kind: "repeated_call" as const,
          days: 90 as const,
        };
        const search = Object.fromEntries(
          new URL(problemsHref("p1", query), "https://cloud.ratel.sh").searchParams,
        );
        assert.deepEqual(parseProblemsQuery(search, 90), query);
      }
    }
  }
});
