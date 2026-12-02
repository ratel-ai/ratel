import assert from "node:assert/strict";
import { test } from "node:test";
import type { UserAgentActionDeps } from "@/lib/agents/user-agent/actions";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { McpOperationError } from "@/lib/mcp/errors";
import { getLogger } from "@/lib/platform/logger";
import { userAgentOperations } from "./user-agent";

/** A User Agent is a person's: a project key never reaches its threads (send, list or read). */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const THREAD = "44444444-4444-4444-8444-444444444444";

const projectKey: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};

test("a project API key cannot send to, list or read a User Agent thread", async () => {
  const touched: string[] = [];
  const deps = (): UserAgentActionDeps => ({
    store: new Proxy({} as UserAgentActionDeps["store"], {
      get: (_target, name) => async () => {
        touched.push(String(name));
        return null;
      },
    }),
    enabledMemberships: async () => [],
    homeProject: async () => null,
    scheduleRun: () => {},
  });
  const operations = new Map(userAgentOperations(deps).map((op) => [op.id, op]));
  const calls: Array<[string, Record<string, unknown>]> = [
    ["send_user_agent_message", { text: "hi", threadId: THREAD }],
    ["list_user_agent_threads", {}],
    ["get_user_agent_thread", { threadId: THREAD }],
  ];
  for (const [id, params] of calls) {
    const operation = operations.get(id);
    assert.ok(operation, id);
    await assert.rejects(
      operation.execute(
        { auth: projectKey, projectId: "", organizationId: null, logger: getLogger("test") },
        operation.params.parse(params),
      ),
      (error: unknown) => error instanceof McpOperationError && error.code === "forbidden",
      id,
    );
  }
  assert.deepEqual(touched, [], "no thread was read or written");
});
