import assert from "node:assert/strict";
import { test } from "node:test";
import { checkGuards, MAX_HOPS, nextHop, RATE_LIMIT } from "./guards";

test("a request from a thread no request opened is hop 1; each request in a chain adds one", () => {
  assert.equal(nextHop(null), 1);
  assert.equal(nextHop(2), 3);
});

test("the guards allow up to the hop limit and under the rate limit", () => {
  assert.deepEqual(checkGuards({ hop: MAX_HOPS, sentInWindow: RATE_LIMIT - 1 }), { ok: true });
});

test("the guards refuse past the hop limit", () => {
  const verdict = checkGuards({ hop: MAX_HOPS + 1, sentInWindow: 0 });
  assert.equal(verdict.ok, false);
  assert.equal(!verdict.ok && verdict.error, "hop_limit");
});

test("the guards refuse at the rate limit", () => {
  const verdict = checkGuards({ hop: 1, sentInWindow: RATE_LIMIT });
  assert.equal(!verdict.ok && verdict.error, "rate_limit");
});
