import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { composition } from "@/lib/composition/ports";
import type { EntitlementsPort, LimitNotice } from "@/lib/contracts/entitlements";
import { indexAllowance, userIndexedCount } from "./limit";

/** The edition of these tests: its number, and its notice when it writes one. */
function withEdition(
  t: TestContext,
  limit: number | undefined,
  limitNotice?: EntitlementsPort["limitNotice"],
): void {
  const previous = composition.entitlements;
  composition.entitlements = {
    ...previous,
    getLimits: (org) => ({
      ...previous.getLimits(org),
      maxIndexedPropertiesPerProject: limit,
    }),
    limitNotice,
  };
  t.after(() => {
    composition.entitlements = previous;
  });
}

const org = { id: "o" };

test("a project has room below the limit, and a notice at it and past it", (t) => {
  withEdition(t, 30);
  assert.deepEqual(indexAllowance(org, 29), { limit: 30, used: 29, notice: null });
  assert.equal(
    indexAllowance(org, 30).notice?.message,
    "This project indexes 30 trace properties of its own, and the limit is 30. Stop one to index another.",
  );
  assert.equal(
    indexAllowance(org, 32).notice?.message,
    "This project indexes 32 trace properties of its own, and the limit is 30. They keep working. Stop 3 to index another.",
  );
});

test("one property is said in the singular", (t) => {
  withEdition(t, 1);
  assert.match(indexAllowance(org, 1).notice?.message ?? "", /indexes 1 trace property of its own/);
});

test("a limit of 0, a missing one and one that is no number leave no room", (t) => {
  for (const limit of [0, undefined, Number.NaN]) {
    withEdition(t, limit);
    const { notice } = indexAllowance(org, 0);
    assert.equal(notice?.message, "Indexing your own trace properties is turned off.");
    assert.equal(notice?.action, null);
  }
});

test("an unlimited edition always has room", (t) => {
  withEdition(t, Number.POSITIVE_INFINITY);
  assert.equal(indexAllowance(org, 10_000).notice, null);
});

test("the edition writes the notice: core gives it the organization, the limit and the count", (t) => {
  const asked: unknown[] = [];
  const written: LimitNotice = { message: "Ask Ann.", action: { label: "Ask", href: "/ask" } };
  withEdition(t, 5, (...args) => {
    asked.push(args);
    return written;
  });
  assert.equal(indexAllowance(org, 4).notice, null);
  assert.deepEqual(asked, []);
  assert.deepEqual(indexAllowance(org, 5).notice, written);
  assert.deepEqual(asked, [[org, "maxIndexedPropertiesPerProject", { limit: 5, used: 5 }]]);
});

test("core's own notice names no plan, price, upgrade or setting", (t) => {
  withEdition(t, 5);
  for (const used of [5, 9])
    assert.doesNotMatch(indexAllowance(org, used).notice?.message ?? "", FORBIDDEN);
  withEdition(t, 0);
  assert.doesNotMatch(indexAllowance(org, 0).notice?.message ?? "", FORBIDDEN);
});

const FORBIDDEN = /plan|price|paid|upgrade|MAX_|limit_overrides/i;

test("only the indexed properties of the project's own count", () => {
  assert.equal(
    userIndexedCount([
      { source: "standard", state: "indexed" },
      { source: "user", state: "indexed" },
      { source: "user", state: "detected" },
    ]),
    1,
  );
});
