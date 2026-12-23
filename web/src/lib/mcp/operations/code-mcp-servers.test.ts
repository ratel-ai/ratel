import assert from "node:assert/strict";
import { test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { buildRegistry } from "@/lib/mcp/registry";
import type { McpServerLinkChoice, McpServerLinkResult } from "@/lib/views/repositories";
import { type CodeMcpServerOperationDeps, codeMcpServerOperations } from "./code-mcp-servers";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const SERVER = "99999999-9999-4999-8999-999999999999";
const auth: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};

/** The operations on fakes: what was changed, and what the change answers. */
function harness(over: Partial<CodeMcpServerOperationDeps> = {}) {
  const changes: [string, string, McpServerLinkChoice][] = [];
  const events: string[] = [];
  let answer: McpServerLinkResult = { ok: true };
  const registry = buildRegistry(
    codeMcpServerOperations({
      enabled: async () => true,
      list: async () => ({
        servers: [
          {
            id: SERVER,
            repositoryId: 7,
            repository: "acme/docs",
            folder: "",
            language: "python",
            entryPoint: "main.py",
            name: "docs",
            codeName: "docs",
            framework: "fastmcp",
            transports: ["http"],
            tools: Array.from({ length: 120 }, (_, i) => ({ name: `t${i}`, description: "x" })),
            moreTools: false,
            dockerfilePath: null,
            status: "detected",
            detectedAtSha: "a".repeat(40),
            detectedAt: "2026-11-30T09:00:00.000Z",
            link: null,
            unlinked: {
              kind: "weak",
              text: "No MCP server of the traces matches it",
              candidates: [],
            },
          },
        ],
        serverKeys: ["docs-prod"],
        detections: {},
      }),
      setLink: async (...change) => {
        changes.push(change);
        return answer;
      },
      trackServerEvent: async (event) => {
        events.push(event);
      },
      ...over,
    }),
  );
  return {
    changes,
    events,
    answers: (next: McpServerLinkResult) => {
      answer = next;
    },
    call: (id: string, args: Record<string, unknown> = {}) =>
      dispatchOperation(id, args, { registry, auth }),
  };
}

test("the list gives the servers, why there is no link, and the keys to choose from", async () => {
  const result = await harness().call("code_mcp_server_list");
  assert.ok(result.ok);
  const data = result.data as {
    servers: { toolCount: number; tools: string[]; unlinked: { kind: string } }[];
    serverKeys: string[];
  };
  assert.equal(data.servers[0].toolCount, 120);
  assert.equal(data.servers[0].tools.length, 100);
  assert.equal(data.servers[0].unlinked.kind, "weak");
  assert.deepEqual(data.serverKeys, ["docs-prod"]);
});

test("the update makes the console's change, once, with its event", async () => {
  const { call, changes, events } = harness();
  await call("code_mcp_server_update", {
    serverId: SERVER,
    link: "manual",
    serverKey: "docs-prod",
  });
  await call("code_mcp_server_update", { serverId: SERVER, link: "none" });
  assert.deepEqual(changes, [
    [PROJECT, SERVER, { link: "manual", serverKey: "docs-prod" }],
    [PROJECT, SERVER, { link: "none" }],
  ]);
  assert.deepEqual(events, Array(2).fill("feature.repositories.mcp_server_link_changed"));
});

test("a change that cannot be made is refused, with what to do", async () => {
  const { call, changes, events, answers } = harness();
  const refused = async (args: Record<string, unknown>) => {
    const result = await call("code_mcp_server_update", { serverId: SERVER, ...args });
    assert.equal(result.ok, false);
    return result as { error: string; message: string };
  };
  assert.equal((await refused({ link: "manual" })).error, "invalid_params");
  assert.equal((await refused({ link: "none", serverKey: "docs-prod" })).error, "invalid_params");
  assert.deepEqual(changes, []);
  const manual = { link: "manual", serverKey: "docs-prod" };
  answers({ ok: false, reason: "not_found" });
  assert.equal((await refused(manual)).error, "not_found");
  answers({ ok: false, reason: "unknown_key" });
  assert.match((await refused(manual)).message, /serverKeys in code_mcp_server_list/);
  answers({ ok: false, reason: "key_taken", by: "billing" });
  assert.match((await refused(manual)).message, /linked by hand to billing/);
  assert.deepEqual(events, []);
});

test("with the switch off for the project, both tools refuse and read nothing", async () => {
  const read = async () => assert.fail("read with the switch off");
  const { call } = harness({ enabled: async () => false, list: read, setLink: read });
  for (const [id, args] of [
    ["code_mcp_server_list", {}],
    ["code_mcp_server_update", { serverId: SERVER, link: "auto" }],
  ] as const) {
    const result = await call(id, args);
    assert.equal((result as { error: string }).error, "forbidden");
  }
});
