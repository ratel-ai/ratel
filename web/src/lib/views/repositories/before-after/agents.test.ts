import assert from "node:assert/strict";
import { test } from "node:test";
import type { DiffFile } from "../selection/diff";
import { type AgentFacts, changedAgents } from "./agents";

const SUPPORT: AgentFacts = {
  name: "Support agent",
  folder: "agents/support",
  model: "claude-sonnet-4",
  prompts: [{ name: "system", text: "You are the support agent of Acme.\nAlways be kind." }],
  tools: ["refund_order", "lookup_order"],
};
const BILLING: AgentFacts = {
  name: "Billing agent",
  folder: "agents/billing",
  model: null,
  prompts: [],
  tools: ["issue_invoice"],
};

const file = (path: string, added: string[] = ["new"], removed: string[] = ["old"]): DiffFile => ({
  path,
  oldPath: path,
  status: "modified",
  binary: false,
  added,
  removed,
});

test("a docs-only change changes no agent", () => {
  const files = [file("README.md"), file("docs/setup.md"), file("agents/support/README.md")];
  assert.deepEqual(changedAgents(files, [SUPPORT, BILLING]), []);
});

test("a file outside every agent's folder changes no agent", () => {
  assert.deepEqual(changedAgents([file("scripts/deploy.py")], [SUPPORT, BILLING]), []);
});

test("a test file in an agent's folder changes no agent", () => {
  assert.deepEqual(changedAgents([file("agents/support/tests/test_agent.py")], [SUPPORT]), []);
});

test("a code file in an agent's folder changes that agent only", () => {
  const changes = changedAgents([file("agents/support/agent.py")], [SUPPORT, BILLING]);
  assert.deepEqual(changes, [
    {
      name: "Support agent",
      folder: "agents/support",
      files: ["agents/support/agent.py"],
      prompts: [],
      tools: [],
      model: null,
    },
  ]);
});

test("a prompt file in the agent's folder is a prompt change", () => {
  const [change] = changedAgents([file("agents/support/prompts/greeting.txt")], [SUPPORT]);
  assert.deepEqual(change.prompts, ["agents/support/prompts/greeting.txt"]);
  assert.deepEqual(change.files, []);
});

test("an edited line of a known prompt names that prompt", () => {
  const [change] = changedAgents(
    [file("agents/support/agent.py", ["Always be kind and short."], ["Always be kind."])],
    [SUPPORT],
  );
  assert.deepEqual(change.prompts, ["system"]);
});

test("a file or a line that names a tool of the agent is a tool change", () => {
  const [byPath] = changedAgents([file("agents/support/tools/refund_order.py")], [SUPPORT]);
  assert.deepEqual(byPath.tools, ["refund_order"]);
  const [byLine] = changedAgents(
    [file("agents/support/agent.py", ["tools=[lookupOrder]"], ["tools=[]"])],
    [SUPPORT],
  );
  assert.deepEqual(byLine.tools, ["lookup_order"]);
});

test("a tool named as often before as after a line's change is not claimed as changed", () => {
  const [change] = changedAgents(
    [
      file(
        "agents/support/agent.py",
        ["tools=[lookup_order, refund_order]"],
        ["tools=[lookup_order]"],
      ),
    ],
    [SUPPORT],
  );
  assert.deepEqual(change.tools, ["refund_order"]);
});

test("a changed model line gives the old and the new model", () => {
  const [change] = changedAgents(
    [file("agents/support/agent.py", ['model="claude-opus-4"'], ['model="claude-sonnet-4"'])],
    [SUPPORT],
  );
  assert.deepEqual(change.model, { from: "claude-sonnet-4", to: "claude-opus-4" });
});

test("a removed model line with no matching new line names only the old model", () => {
  const [change] = changedAgents(
    [file("agents/support/agent.py", ["model=pick_model()"], ['model="claude-sonnet-4"'])],
    [SUPPORT],
  );
  assert.deepEqual(change.model, { from: "claude-sonnet-4", to: null });
});

test("a file belongs to the deepest agent folder that holds it", () => {
  const root: AgentFacts = { ...BILLING, name: "Root agent", folder: "" };
  const changes = changedAgents(
    [file("agents/support/agent.py"), file("main.py")],
    [root, SUPPORT],
  );
  assert.deepEqual(
    changes.map((one) => [one.name, one.files]),
    [
      ["Root agent", ["main.py"]],
      ["Support agent", ["agents/support/agent.py"]],
    ],
  );
});
