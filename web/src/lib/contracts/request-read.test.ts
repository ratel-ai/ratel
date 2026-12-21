import assert from "node:assert/strict";
import { test } from "node:test";
import { requestRead } from "./request-read";

test("inside a request it waits for Next's io()", async () => {
  let waited = false;
  await requestRead(async () => {
    waited = true;
  });
  assert.equal(waited, true);
});

test("in a prerender it never resolves, so nothing after it is baked into the build", async () => {
  let resolved = false;
  void requestRead(() => new Promise<void>(() => {})).then(() => {
    resolved = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(resolved, false);
});

test("outside Next (a test, a script) there is no prerender to stop: it resolves at once", async () => {
  await requestRead();
});

test("inside a cache scope, where io() resolves at once, it resolves too", async () => {
  await requestRead(() => Promise.resolve());
});

test("any other refusal (inside after()) still throws", async () => {
  const refusal = new Error("Route /x used `io()` inside `after()` while rendering.");
  await assert.rejects(
    requestRead(() => {
      throw refusal;
    }),
    refusal,
  );
});
