import assert from "node:assert/strict";
import { test } from "node:test";
import { listRows, systemRows } from "../systems";

const P1 = "11111111-1111-4111-8111-111111111111";
const root = `/project/${P1}`;

const agent = (key: string, extra: { workflow?: boolean; hidden?: boolean } = {}) => ({
  key,
  displayName: key.toUpperCase(),
  calls: 10,
  errors: 1,
  hidden: extra.hidden ?? false,
  ...(extra.workflow ? { workflow: true } : {}),
});

test("All Systems lists agents, workflows and MCP servers, each linked to its own page", () => {
  const rows = systemRows(
    P1,
    [agent("planner"), agent("nightly", { workflow: true })],
    [{ key: "docs", displayName: "docs", role: "provided", calls: 4, errors: 0 }],
    { range: "7d" },
  );
  assert.deepEqual(
    rows.map((row) => [row.name, row.kind, row.href]),
    [
      ["PLANNER", "Agent", `${root}/agents/planner?range=7d`],
      ["NIGHTLY", "Workflow", `${root}/workflows/nightly?range=7d`],
      ["docs", "MCP server · provided", `${root}/mcp/docs?role=provided&range=7d`],
    ],
  );
});

test("Agents and Workflows each keep their own systems; hidden ones only on request", () => {
  const rows = [
    agent("planner"),
    agent("old", { hidden: true }),
    agent("nightly", { workflow: true }),
    agent("retired", { workflow: true, hidden: true }),
  ];
  const keys = (list: { key: string }[]) => list.map((row) => row.key);
  const agents = listRows(rows, "agents", false);
  assert.deepEqual(keys(agents.shown), ["planner"]);
  assert.equal(agents.hiddenCount, 1);
  assert.deepEqual(keys(listRows(rows, "agents", true).shown), ["planner", "old"]);
  const workflows = listRows(rows, "workflows", false);
  assert.deepEqual(keys(workflows.shown), ["nightly"]);
  assert.equal(workflows.hiddenCount, 1);
});
