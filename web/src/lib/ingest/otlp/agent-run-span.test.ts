import assert from "node:assert/strict";
import { test } from "node:test";
import { agentRunName, isAgentRunSpan } from "./agent-run-span";

const ROOT = { parentSpanId: null };
const CHILD = { parentSpanId: "1".repeat(16) };
const op = (operation: string) => ({ "gen_ai.operation.name": operation });

test("a run is an invoke_* root, or any span marked as the outermost invocation", () => {
  for (const operation of ["invoke_agent", "invoke_workflow", "invoke_runner"]) {
    assert.equal(isAgentRunSpan({ ...ROOT, attributes: op(operation) }), true, operation);
    assert.equal(isAgentRunSpan({ ...CHILD, attributes: op(operation) }), false, operation);
    const marked = { ...op(operation), "gen_ai.agent.invocation.root": true };
    assert.equal(isAgentRunSpan({ ...CHILD, attributes: marked }), true, operation);
  }
  for (const operation of ["chat", "create_agent", "execute_tool", "embeddings"])
    assert.equal(isAgentRunSpan({ ...ROOT, attributes: op(operation) }), false, operation);
  assert.equal(isAgentRunSpan({ ...ROOT, attributes: {} }), false);
  const unmarked = { ...op("invoke_agent"), "gen_ai.agent.invocation.root": false };
  assert.equal(isAgentRunSpan({ ...CHILD, attributes: unmarked }), false);
});

test("a run is named by its agent or workflow, then the older workflow key, then its span name", () => {
  const name = "invoke_workflow from-span";
  const workflow = op("invoke_workflow");
  const older = { ...workflow, "gen_ai.workflow.name": "from-workflow-key" };
  assert.equal(agentRunName({ name, attributes: workflow }), "from-span");
  assert.equal(agentRunName({ name, attributes: older }), "from-workflow-key");
  assert.equal(
    agentRunName({ name, attributes: { ...older, "gen_ai.agent.name": "order-sync" } }),
    "order-sync",
  );
  assert.equal(agentRunName({ name, attributes: { ...older, "gen_ai.agent.id": "a-1" } }), "a-1");
  assert.equal(agentRunName({ name: "invoke_workflow", attributes: workflow }), null);
  assert.equal(agentRunName({ name: "nightly sync", attributes: workflow }), "nightly sync");
});
