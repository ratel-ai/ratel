import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "node:http";
import { afterEach, test } from "node:test";
import { captureGlobalState, restoreLeaks } from "./global-state.mjs";

// Each case leaks one thing on purpose. `restoreLeaks` names it and puts the old state back.
const CASES = {
  "a new environment variable": [
    () => (process.env.TEST_SHARDS_LEAK = "1"),
    "process.env.TEST_SHARDS_LEAK",
  ],
  "a changed environment variable": [() => (process.env.PATH = "/nowhere"), "process.env.PATH"],
  "a removed environment variable": [() => delete process.env.PATH, "process.env.PATH"],
  "a replaced fetch": [() => (globalThis.fetch = async () => new Response()), "globalThis.fetch"],
  "a frozen clock": [() => (Date.now = () => 0), "Date.now"],
  "a fake Date": [() => (globalThis.Date = class extends Date {}), "globalThis.Date"],
  "a silenced console": [() => (console.error = () => {}), "console.error"],
  "a new global": [() => (globalThis.testShardsLeak = {}), "globalThis.testShardsLeak"],
  "a global with a symbol key": [
    () => (globalThis[Symbol.for("test.shards.leak")] = {}),
    "globalThis[Symbol(test.shards.leak)]",
  ],
  "a changed prototype": [
    () => (Array.prototype.testShardsLeak = 1),
    "Array.prototype.testShardsLeak",
  ],
  "a replaced function of a Node module": [
    () => (fs.readFileSync = () => ""),
    "node:fs.readFileSync",
  ],
  "a process listener": [() => process.on("SIGUSR2", listener), "process listeners of SIGUSR2"],
};
const listener = () => {};

for (const [name, [leak, what]] of Object.entries(CASES)) {
  test(`${name} is a leak, and it is put back`, () => {
    const before = captureGlobalState();
    leak();
    const leaks = restoreLeaks(before);
    assert.deepEqual(leaks, [what]);
    assert.deepEqual(restoreLeaks(before), []);
  });
}

test("a registered OpenTelemetry provider is a leak, and the registry stays", () => {
  const key = Symbol.for("opentelemetry.js.api.1");
  const before = captureGlobalState();
  globalThis[key] = { version: "1.9.0", context: {}, trace: {} };
  assert.deepEqual(restoreLeaks(before), ["OpenTelemetry trace"]);
  assert.deepEqual(Object.keys(globalThis[key]), ["version", "context"]);
  delete globalThis[key];
});

test("what a package sets one time when it loads is no leak, and it stays for the next file", () => {
  const before = captureGlobalState();
  const key = Symbol.for("@next/work-async-storage@1.0.0");
  globalThis[key] = {};
  process.on("exit", listener);
  assert.deepEqual(restoreLeaks(before), []);
  assert.ok(key in globalThis);
  assert.ok(process.rawListeners("exit").includes(listener));
  delete globalThis[key];
  process.off("exit", listener);
});

test("a global set to undefined is the same as no global", () => {
  const before = captureGlobalState();
  globalThis.testShardsLeak = undefined;
  assert.deepEqual(restoreLeaks(before), []);
  delete globalThis.testShardsLeak;
});

test("a changed working directory is a leak", () => {
  const before = captureGlobalState();
  process.chdir("/");
  assert.deepEqual(restoreLeaks(before), ["process.cwd()"]);
  assert.deepEqual(restoreLeaks(before), []);
});

const servers = [];
afterEach(() => Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(done)))));

test("a server that still listens is a leak", async () => {
  const before = captureGlobalState();
  const server = createServer();
  servers.push(server);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  assert.deepEqual(restoreLeaks(before), ["an open server"]);
});

test("a change that the test took back is no leak", () => {
  const before = captureGlobalState();
  const { PATH } = process.env;
  const { fetch } = globalThis;
  process.env.PATH = "/nowhere";
  globalThis.fetch = async () => new Response();
  process.env.PATH = PATH;
  globalThis.fetch = fetch;
  assert.deepEqual(restoreLeaks(before), []);
});
