import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import type { CoreFlag, FeatureFlagsPort } from "@/lib/contracts/feature-flags";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { assembleOperations } from "@/lib/mcp/operations";
import { NO_SESSION_ISSUE_TOOLS, sessionIssueToolsForCaller } from "./session-issue-tools";

/**
 * The session issue tools exist only behind their switches, as the console's pages do: with every
 * switch off a client lists what it listed before them, and the Project Agent's own two tools are
 * never listed to anyone but the Project Agent.
 */

const ARCHIVE_TOOLS = ["set_issue_archived", "set_fix_archived"];
const AGENT_TOOLS = ["record_issue_finding", "propose_session_issue"];
const ALL = ["get_session_issues", ...ARCHIVE_TOOLS, ...AGENT_TOOLS];

const listed = (options: Parameters<typeof assembleOperations>[0]) =>
  ALL.filter((id) => assembleOperations(options).some((operation) => operation.id === id));

test("with every switch off, no session issue tool is listed", () => {
  assert.deepEqual(listed({}), []);
  assert.deepEqual(listed({ agents: true, agentRoutines: true }), []);
});

test("each switch lists only its own tools", () => {
  assert.deepEqual(listed({ sessionIssues: true }), ["get_session_issues"]);
  assert.deepEqual(listed({ issueArchive: true }), ARCHIVE_TOOLS);
  // The Project Agent's tools: in its own toolset (`agentRoutines`) only.
  assert.deepEqual(listed({ sessionIssueAgent: true }), []);
  assert.deepEqual(listed({ sessionIssueAgent: true, agents: true }), []);
  assert.deepEqual(listed({ sessionIssueAgent: true, agentRoutines: true }), AGENT_TOOLS);
});

function port(on: readonly CoreFlag[], asked: string[] = []) {
  const flags: FeatureFlagsPort = {
    enabled: async (flag, subject) => {
      asked.push(`${flag}@${subject.organizationId}`);
      return on.includes(flag);
    },
  };
  return { config: resolveConfig({ override: {} }), edition: "Ratel", port: flags };
}

const projectKey: McpAuthContext = {
  kind: "api-key",
  projectId: "11111111-1111-4111-8111-111111111111",
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};

test("a project-bound caller gets its organization's switches", async () => {
  const asked: string[] = [];
  assert.deepEqual(await sessionIssueToolsForCaller(projectKey, port(["sessionIssues"], asked)), {
    sessionIssues: true,
    issueArchive: true,
    sessionIssueAgent: false,
  });
  assert.deepEqual(await sessionIssueToolsForCaller(projectKey, port(["sessionIssueModel"])), {
    sessionIssues: false,
    issueArchive: false,
    sessionIssueAgent: true,
  });
  assert.ok(asked.every((one) => one.endsWith("@org-1")));
  assert.deepEqual(
    await sessionIssueToolsForCaller(
      { ...projectKey, organization: null },
      port(["sessionIssues"]),
    ),
    NO_SESSION_ISSUE_TOOLS,
  );
});

test("a failed decision hides the tools", async () => {
  const down: FeatureFlagsPort = {
    enabled: async () => {
      throw new Error("flag service down");
    },
  };
  assert.deepEqual(
    await sessionIssueToolsForCaller(projectKey, {
      config: resolveConfig({ override: {} }),
      edition: "Ratel",
      port: down,
    }),
    NO_SESSION_ISSUE_TOOLS,
  );
});
