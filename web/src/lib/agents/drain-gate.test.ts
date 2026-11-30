import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import type { DrainStep } from "@/lib/contracts/registry";
import { agentsCanRun, onlyWhenAgentsCanRun } from "./drain-gate";

const touches: DrainStep = {
  name: "agent_events_collect",
  phase: "before",
  run: async () => {
    throw new Error("the database was touched");
  },
};

test("an agents drain step does nothing, and reads no database, while the agents cannot run", async () => {
  const [step] = onlyWhenAgentsCanRun([touches], () => false);
  assert.equal(step.name, "agent_events_collect");
  assert.equal(step.phase, "before");
  assert.deepEqual(await step.run(), {});
});

test("an agents drain step runs as it is while the agents can run", async () => {
  const [step] = onlyWhenAgentsCanRun(
    [{ name: "agent_events_prune", phase: "after", run: async () => ({ agentEventsPruned: 2 }) }],
    () => true,
  );
  assert.deepEqual(await step.run(), { agentEventsPruned: 2 });
});

test("the agents cannot run with no model", () => {
  assert.equal(agentsCanRun(resolveConfig({ env: { ANTHROPIC_API_KEY: "sk-ant-test" } })), true);
  assert.equal(agentsCanRun(resolveConfig({ env: {} })), false);
});
