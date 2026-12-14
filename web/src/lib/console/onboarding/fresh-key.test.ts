import assert from "node:assert/strict";
import { test } from "node:test";
import { createFreshKeys } from "./fresh-key";

const KEY = { apiKey: "rtl_test_key", keyRevealable: false };

test("the key made with a project is there for that project, not another", () => {
  const keys = createFreshKeys(() => true);
  keys.keep("p-1", KEY);
  assert.deepEqual(keys.read("p-1"), KEY);
  assert.equal(keys.read("p-2"), undefined);
});

test("a kept key tells whoever listens, until they stop", () => {
  const keys = createFreshKeys(() => true);
  let calls = 0;
  const stop = keys.subscribe(() => {
    calls += 1;
  });
  keys.keep("p-1", KEY);
  stop();
  keys.keep("p-2", KEY);
  assert.equal(calls, 1);
});

test("on the server nothing is kept: a key never outlives the browser tab that made it", () => {
  const keys = createFreshKeys(() => false);
  keys.keep("p-1", KEY);
  assert.equal(keys.read("p-1"), undefined);
});
