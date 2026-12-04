import assert from "node:assert/strict";
import { test } from "node:test";
import { secretSourceOf, toolGroupsOf } from "../configuration-view";

const SECRETS = [
  { name: "A_KEY", source: "missing" as const, updatedAt: null },
  { name: "B_KEY", source: "sandbox" as const, updatedAt: "2026-12-01T00:00:00.000Z" },
  { name: "C_KEY", source: "project" as const, updatedAt: "2026-12-01T00:00:00.000Z" },
];

test("a secret of the newest version has the source the page knows; an older name a sandbox value has is the sandbox's; else unknown", () => {
  const undeclared = [{ name: "OLD_KEY", updatedAt: "2026-12-01T00:00:00.000Z" }];
  assert.equal(secretSourceOf("A_KEY", SECRETS, undeclared), "missing");
  assert.equal(secretSourceOf("B_KEY", SECRETS, undeclared), "sandbox");
  assert.equal(secretSourceOf("C_KEY", SECRETS, undeclared), "project");
  assert.equal(secretSourceOf("OLD_KEY", SECRETS, undeclared), "sandbox");
  // The project values of names the newest version does not declare are not on the page.
  assert.equal(secretSourceOf("GONE_KEY", SECRETS, undeclared), null);
});

test("the tools group by mode, live first, then recorded, then simulated; an empty mode has no group", () => {
  const groups = toolGroupsOf([
    { name: "search", mode: "simulated" },
    { name: "refund", mode: "live" },
    { name: "lookup", mode: "live" },
    { name: "weather", mode: "simulated" },
  ]);
  assert.deepEqual(
    groups.map((group) => [group.mode, group.tools]),
    [
      ["live", ["refund", "lookup"]],
      ["simulated", ["search", "weather"]],
    ],
  );
  assert.deepEqual(toolGroupsOf([]), []);
});
