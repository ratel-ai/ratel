import assert from "node:assert/strict";
import { test } from "node:test";
import { BUILD_REQUEST, fakeBuildTools, sandboxBuilderContract } from "./sandbox-builder.contract";
import { createFakeSandboxBuilder } from "./sandbox-builder.fake";

sandboxBuilderContract("in-memory fake", () => createFakeSandboxBuilder());

test("the fake pushes with the lent key, then ends as it was told", async () => {
  const pushed: string[] = [];
  const builder = createFakeSandboxBuilder({
    onPush: async (key) => {
      pushed.push(key);
    },
    status: "over_budget",
    spendUsd: 5.2,
  });
  const tools = fakeBuildTools();
  const result = await builder.build(BUILD_REQUEST, tools);
  assert.equal(pushed.length, 1);
  assert.equal(tools.pushKeys, 1);
  assert.equal(result.status, "over_budget");
  assert.equal(result.spendUsd, 5.2);
  assert.deepEqual(builder.requests, [BUILD_REQUEST]);
});

test("a fake told not to push never asks for the key", async () => {
  const tools = fakeBuildTools();
  const result = await createFakeSandboxBuilder({ pushes: false }).build(BUILD_REQUEST, tools);
  assert.equal(tools.pushKeys, 0);
  assert.equal(result.status, "succeeded");
});
