import assert from "node:assert/strict";
import { test } from "node:test";
import { UI_TIMEOUT_MS } from "./commands";
import { PAGE_POLL_MAX_MS, PAGE_POLL_MS, pagePollDelay } from "./poll";

test("the page asks for commands fast at first, then backs off to a cap", () => {
  assert.equal(pagePollDelay(0), PAGE_POLL_MS);
  const delays = Array.from({ length: 12 }, (_, idle) => pagePollDelay(idle));
  for (let i = 1; i < delays.length; i++) {
    assert.ok((delays[i] ?? 0) >= (delays[i - 1] ?? 0), "it never speeds up while idle");
  }
  assert.equal(delays.at(-1), PAGE_POLL_MAX_MS);
  assert.ok(delays[3] !== undefined && delays[3] > PAGE_POLL_MS, "it slows after a few idle asks");
});

test("the slowest ask still takes a command well inside the run's wait for the page", () => {
  assert.ok(PAGE_POLL_MAX_MS * 4 <= UI_TIMEOUT_MS);
});

test("ten minutes with no command cost far fewer asks than a fixed 700 ms", () => {
  let elapsed = 0;
  let asks = 0;
  while (elapsed < 10 * 60_000) {
    elapsed += pagePollDelay(asks);
    asks += 1;
  }
  assert.ok(asks < 200, `${asks} asks`);
});
