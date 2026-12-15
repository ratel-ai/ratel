import assert from "node:assert/strict";
import { test } from "node:test";
import { assembleOperations } from "@/lib/mcp/operations";

/**
 * The session issue tools are always listed, as the console's pages always show the issues. The
 * Project Agent's own two tools are never listed to anyone but the Project Agent.
 */

const ARCHIVE_TOOLS = ["set_issue_archived", "set_fix_archived"];
const AGENT_TOOLS = ["record_issue_finding", "propose_session_issue"];
const ALL = ["get_session_issues", ...ARCHIVE_TOOLS, ...AGENT_TOOLS];

const listed = (options: Parameters<typeof assembleOperations>[0]) =>
  ALL.filter((id) => assembleOperations(options).some((operation) => operation.id === id));

test("an MCP client gets the session issue tools, never the Project Agent's own", () => {
  assert.deepEqual(listed({}), ["get_session_issues", ...ARCHIVE_TOOLS]);
});

test("the Project Agent's toolset adds its own two tools", () => {
  assert.deepEqual(listed({ projectAgentToolset: true }), ALL);
});
