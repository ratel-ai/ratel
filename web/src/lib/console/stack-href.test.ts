import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { stackHref } from "./stack-href";

describe("stackHref", () => {
  it("is the next href when nothing is loading", () => {
    assert.equal(stackHref("/p?a=1&b=2", "/p?a=1&b=2", "/p?b=2"), "/p?b=2");
  });

  it("keeps a removal still loading when a second one follows", () => {
    // `a` was removed and is loading; the chip of `b` was built with `a` still set.
    assert.equal(stackHref("/p?a=1&b=2&days=7", "/p?b=2&days=7", "/p?a=1&days=7"), "/p?days=7");
  });

  it("carries a value that the next href sets or changes", () => {
    assert.equal(stackHref("/p?a=1&b=2", "/p?b=2", "/p?a=1&b=2&c=3"), "/p?b=2&c=3");
    assert.equal(stackHref("/p?a=1&b=2", "/p?b=2", "/p?a=1&b=5"), "/p?b=5");
  });

  it("goes to the next href's path and drops an empty query", () => {
    assert.equal(stackHref("/p?a=1", "/p", "/q?a=1"), "/q");
  });
});
