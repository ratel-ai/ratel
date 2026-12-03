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

test("the agents cannot run with the flag off for everyone, or with no model", () => {
  const oss = { edition: "Ratel OSS", port: undefined };
  const on = resolveConfig({ env: { FF_AGENTS: "1", ANTHROPIC_API_KEY: "sk-ant-test" } });
  assert.equal(agentsCanRun({ ...oss, config: on }), true);
  // The flag unset in the open-source edition: off for every project.
  const unset = resolveConfig({ env: { ANTHROPIC_API_KEY: "sk-ant-test" } });
  assert.equal(agentsCanRun({ ...oss, config: unset }), false);
  // The flag on, but no model key.
  const noKey = resolveConfig({ env: { FF_AGENTS: "1" } });
  assert.equal(agentsCanRun({ ...oss, config: noKey }), false);
  // An edition that decides the flag per organization: it may be on, so the steps run.
  const decided = { edition: "Ratel", port: { enabled: async () => true } } as never;
  assert.equal(agentsCanRun({ ...(decided as object), config: unset } as never), true);
});
