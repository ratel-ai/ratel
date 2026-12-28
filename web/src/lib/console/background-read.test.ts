import assert from "node:assert/strict";
import { test } from "node:test";
import {
  backgroundRead,
  isNetworkError,
  orUnreachable,
  UNREACHABLE,
} from "@/lib/console/background-read";

const NETWORK_ERRORS = [
  "Failed to fetch", // Chromium
  "network error", // Chromium, the answer cut off
  "Load failed", // Safari
  "The network connection was lost.", // Safari
  "The Internet connection appears to be offline.", // Safari
  "NetworkError when attempting to fetch resource.", // Firefox
].map((message) => new TypeError(message));

const FAULTS = [
  new Error("Failed to fetch"),
  new TypeError("Cannot read properties of undefined (reading 'cards')"),
  // A stale build: `StaleBuildRecovery` must still see it.
  new TypeError("Failed to fetch dynamically imported module: https://x/a.js"),
  new Error('Server Action "00271ec1" was not found on the server.'),
  "Failed to fetch",
  undefined,
];

test("only a fetch that found no network is a network error", () => {
  for (const error of NETWORK_ERRORS) assert.equal(isNetworkError(error), true, error.message);
  for (const error of FAULTS) assert.equal(isNetworkError(error), false, String(error));
});

test("a background read gives its answer, and null while the network is gone", async () => {
  assert.equal(await backgroundRead(async () => "cards"), "cards");
  for (const error of NETWORK_ERRORS) {
    assert.equal(await backgroundRead(() => Promise.reject(error)), null, error.message);
  }
});

test("a background read still fails on every other error", async () => {
  for (const error of FAULTS) {
    const seen = await backgroundRead(() => Promise.reject(error)).then(
      () => assert.fail("the read must fail"),
      (reason: unknown) => reason,
    );
    assert.equal(seen, error);
  }
});

test("an action a person starts answers why it failed while the network is gone", async () => {
  assert.deepEqual(await orUnreachable(async () => ({ ok: true as const })), { ok: true });
  for (const error of NETWORK_ERRORS) {
    assert.deepEqual(await orUnreachable(() => Promise.reject(error)), {
      ok: false,
      error: UNREACHABLE,
    });
  }
  for (const error of FAULTS) {
    const seen = await orUnreachable(() => Promise.reject(error)).then(
      () => assert.fail("the action must fail"),
      (reason: unknown) => reason,
    );
    assert.equal(seen, error);
  }
});
