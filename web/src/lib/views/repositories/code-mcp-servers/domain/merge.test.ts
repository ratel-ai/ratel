import assert from "node:assert/strict";
import { test } from "node:test";
import type { DetectedServer } from "./find-servers";
import { planServers, type StoredServer } from "./merge";

const stored = (id: string, over: Partial<StoredServer> = {}): StoredServer => ({
  id,
  folder: "apps/mcp",
  language: "typescript",
  entryPoint: "apps/mcp/src/server.ts",
  name: "acme",
  tools: ["a", "b"],
  ...over,
});
const found = (entryPoint: string, over: Partial<DetectedServer> = {}): DetectedServer => ({
  folder: "apps/mcp",
  language: "typescript",
  entryPoint,
  name: "acme",
  packageName: null,
  framework: "mcp-sdk",
  transports: [],
  tools: ["a", "b"].map((name) => ({ name, description: null })),
  possibleTools: [],
  dynamicTools: false,
  dockerfilePath: null,
  ...over,
});
const plan = (before: StoredServer[], after: DetectedServer[]) => {
  const { save, missing } = planServers(before, after);
  return { save: save.map(({ id, server }) => [id, server.entryPoint]), missing };
};

test("a server keeps its row at the same entry point, also with a new name and new tools", () => {
  const server = found("apps/mcp/src/server.ts", { name: "renamed", tools: [] });
  assert.deepEqual(plan([stored("1")], [server]), {
    save: [["1", server.entryPoint]],
    missing: [],
  });
});

test("a moved server keeps its row by its name, or by its tools when the code computes the name", () => {
  const moved = "packages/mcp/server.ts";
  assert.deepEqual(plan([stored("1")], [found(moved, { tools: [] })]), {
    save: [["1", moved]],
    missing: [],
  });
  assert.deepEqual(plan([stored("1", { name: null })], [found(moved, { name: null })]), {
    save: [["1", moved]],
    missing: [],
  });
});

test("a server that is not surely the moved one is new, and the old one is missing", () => {
  const other = found("apps/mcp/src/other.ts", {
    name: null,
    tools: [{ name: "z", description: null }],
  });
  assert.deepEqual(plan([stored("1")], [other]), {
    save: [[null, other.entryPoint]],
    missing: ["1"],
  });
  // Two servers have the old name: neither takes its row.
  const twins = [found("one/server.ts"), found("two/server.ts")];
  assert.deepEqual(plan([stored("1")], twins), {
    save: [
      [null, "one/server.ts"],
      [null, "two/server.ts"],
    ],
    missing: ["1"],
  });
});
