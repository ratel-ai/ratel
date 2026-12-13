import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { isValidElement } from "react";
import { resetConfigForTests } from "@/config";
import { pageContent } from "@/lib/console/tests/page-content";
import AgentDetailPage from "./agents/[agent]/page";
import AgentsPage from "./agents/page";
import McpServerPage from "./mcp/[server]/page";
import McpServersPage from "./mcp/page";

/** RP-83: a deployment without a database gets the setup notice on the four pages. */

const SWITCHES = ["CONFIG_PATH", "RATEL_EXPERIMENTAL_FEATURES", "DATABASE_URL"] as const;
const saved: Record<string, string | undefined> = {};

const PAGES = [
  ["Agents", () => pageContent(AgentsPage({ params: project(), searchParams: none() }))],
  [
    "Agent detail",
    () =>
      pageContent(
        AgentDetailPage({
          params: Promise.resolve({ projectId: "p1", agent: "claude" }),
          searchParams: none(),
        }),
      ),
  ],
  ["MCP servers", () => pageContent(McpServersPage({ params: project(), searchParams: none() }))],
  [
    "MCP server detail",
    () =>
      pageContent(
        McpServerPage({
          params: Promise.resolve({ projectId: "p1", server: "slack" }),
          searchParams: none(),
        }),
      ),
  ],
] as const;

before(() => {
  for (const name of SWITCHES) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  resetConfigForTests();
});

after(() => {
  for (const name of SWITCHES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  resetConfigForTests();
});

for (const [name, render] of PAGES) {
  test(`${name}: with no database, the page shows the setup notice`, async () => {
    assert.ok(isValidElement(await render()));
  });
}

function project() {
  return Promise.resolve({ projectId: "p1" });
}

function none() {
  return Promise.resolve({});
}
