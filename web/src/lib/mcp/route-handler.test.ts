import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, test } from "node:test";
import { resetConfigForTests } from "@/config";
import { composition } from "@/lib/composition/ports";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { McpOperationError } from "@/lib/mcp/errors";
import { assembleOperations } from "@/lib/mcp/operations";
import {
  createMcpRouteHandler,
  type McpRouteDeps,
  methodNotAllowed,
} from "@/lib/mcp/route-handler";
import { STAGE_META_KEY, TOOL_STAGES } from "@/lib/mcp/stages";
import { createTokenBucketRateLimiter } from "@/lib/platform/rate-limit";

// The pinned tools/list is the list without a ClickHouse URL: the test preload's URL would add the
// operator's ClickHouse tools (monitoring/clickhouse.test.ts has them), and these tests read no
// telemetry.
const clickHouseUrl = process.env.CLICKHOUSE_URL;
delete process.env.CLICKHOUSE_URL;
resetConfigForTests();
after(() => {
  if (clickHouseUrl !== undefined) process.env.CLICKHOUSE_URL = clickHouseUrl;
  resetConfigForTests();
});

/**
 * End-to-end protocol coverage.
 *
 * Route handlers are plain functions, so a real MCP conversation can be driven
 * without a server: build JSON-RPC envelopes, call the handler, assert on the
 * responses. This is the test that would catch a client failing to connect.
 */
const PROJECT = "11111111-1111-4111-8111-111111111111";

const auth: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};

function deps(overrides: Partial<McpRouteDeps> = {}): McpRouteDeps {
  return {
    authenticate: async () => ({ ok: true, auth }),
    credentialLimiter: createTokenBucketRateLimiter({ limitPerMinute: 20, burst: 40 }),
    perKeyLimiter: createTokenBucketRateLimiter({ limitPerMinute: 60, burst: 120 }),
    projectLimiter: createTokenBucketRateLimiter({ limitPerMinute: 180, burst: 300 }),
    organizationLimiter: createTokenBucketRateLimiter({ limitPerMinute: 300, burst: 450 }),
    globalLimiter: createTokenBucketRateLimiter({ limitPerMinute: 600, burst: 900 }),
    trackServerEvent: (async () => undefined) as never,
    launchAccess: async () => true,
    // The pinned surface is without the RQL tools: route-handler.rql.test.ts has them.
    // And without get_root_causes (`sentimentAnalysis`, on by default in OSS): the pinned surface is every switch off.
    rootCauses: async () => false,
    ...overrides,
  };
}

function rpc(method: string, params: unknown = {}, id: number | null = 1) {
  return new Request("https://cloud.ratel.sh/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer rtl_test" },
    body: JSON.stringify(
      id === null ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params },
    ),
  });
}

async function call(method: string, params: unknown = {}, id: number | null = 1) {
  const handler = createMcpRouteHandler(deps());
  const response = await handler(rpc(method, params, id));
  return { response, body: response.status === 202 ? null : await response.json() };
}

test("initialize negotiates and advertises the tools capability", async () => {
  const { response, body } = await call("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  });

  assert.equal(response.status, 200);
  assert.equal(body.jsonrpc, "2.0");
  assert.ok(body.result.capabilities.tools, "must advertise tools");
  assert.equal(body.result.serverInfo.name, "ratel");
  assert.match(body.result.instructions, /^Ratel: agent context-usage analytics\./);
});

test("an edition's product name introduces the server, names it and its 401 realm", async (t) => {
  composition.productName = { full: "Acme Edition", short: "Acme" };
  t.after(() => {
    composition.productName = undefined;
  });
  const { body } = await call("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  });
  assert.equal(body.result.serverInfo.name, "acme-edition");
  assert.match(body.result.instructions, /^Acme Edition: agent context-usage analytics\./);

  const handler = createMcpRouteHandler(
    deps({
      authenticate: async () => {
        throw new Error("boom");
      },
    }),
  );
  const response = await handler(rpc("tools/list"));
  assert.match(response.headers.get("www-authenticate") ?? "", /^Bearer realm="acme-edition", /);
});

test("without an edition's name the 401 realm stays ratel", async () => {
  const handler = createMcpRouteHandler(
    deps({
      authenticate: async () => {
        throw new Error("boom");
      },
    }),
  );
  const response = await handler(rpc("tools/list"));
  assert.match(response.headers.get("www-authenticate") ?? "", /^Bearer realm="ratel", /);
});

test("an older protocol version still negotiates", async () => {
  const { body } = await call("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "old-client", version: "1.0.0" },
  });

  assert.ok(body.result.protocolVersion);
});

test("tools/list exposes every operation as its own tool, plus whoami", async () => {
  const { body } = await call("tools/list");
  const names: string[] = body.result.tools.map((tool: { name: string }) => tool.name);

  // App-only operations (a view's own reads) are listed only with mcpApps on.
  assert.equal(
    names.length,
    assembleOperations().filter((operation) => !operation.appOnly).length + 1,
    "one tool per operation, plus whoami",
  );
  assert.ok(names.includes("whoami"));
  // Named for what they do, so a client's tool picker is readable.
  for (const expected of ["list_traces", "get_cost_by_day", "get_improvement_signals"]) {
    assert.ok(names.includes(expected), `${expected} should be directly callable`);
  }
  assert.ok(!names.includes("execute_operation"), "the gateway façade is gone");
});

test("every tool the console offers is listed for anyone with app access, loop tools included", async () => {
  const { body } = await call("tools/list");
  const names: string[] = body.result.tools.map((tool: { name: string }) => tool.name);

  for (const expected of [
    "list_insights",
    "get_fix",
    "run_eval",
    "create_experiment",
    "mark_fix_shipped",
    "change_task_eval_set",
  ]) {
    assert.ok(names.includes(expected), `${expected} should be listed`);
  }
});

test("a signed-in person without app access is refused at the door with 403", async () => {
  const handler = createMcpRouteHandler(
    deps({
      authenticate: async () => ({
        ok: true,
        auth: { kind: "oauth", externalUserId: "user_no_access", userId: "row-1", memberships: [] },
      }),
      launchAccess: async () => false,
    }),
  );
  const response = await handler(rpc("tools/list"));
  const body = await response.json();

  assert.equal(response.status, 403);
  assert.equal(body.error, "forbidden");
  assert.equal(body.reason, "no_launch_access");
});

/**
 * The tools/list surface: every tool's name, title, description, schema,
 * annotations and stage `_meta`, pinned so a change to what a client sees is a
 * reviewed diff, never a side effect. First captured before RC-43; re-cut for
 * UI parity (RC-234). Regenerate deliberately with
 * `UPDATE_MCP_TOOLS_FIXTURE=1 pnpm test` and review the JSON diff.
 */
const TOOLS_FIXTURE = new URL("./__fixtures__/tools-list.json", import.meta.url);
const PINNED_TOOLS: Array<Record<string, unknown> & { name: string }> = JSON.parse(
  readFileSync(TOOLS_FIXTURE, "utf8"),
);

test("every tool definition is exactly what the fixture pins", async () => {
  const { body } = await call("tools/list");
  const tools: Array<Record<string, unknown> & { name: string }> = body.result.tools;
  if (process.env.UPDATE_MCP_TOOLS_FIXTURE === "1") {
    writeFileSync(TOOLS_FIXTURE, `${JSON.stringify(tools, null, 2)}\n`);
    return;
  }

  const listed = new Map(tools.map((tool) => [tool.name, tool]));
  for (const pinned of PINNED_TOOLS) {
    assert.deepEqual(listed.get(pinned.name), pinned, `${pinned.name} must be listed unchanged`);
  }
  assert.deepEqual(tools, PINNED_TOOLS, "the whole list, order included");
});

test("each staged tool publishes its stage, and only that, as _meta", async () => {
  const { body } = await call("tools/list");
  for (const tool of body.result.tools as Array<{
    name: string;
    _meta?: Record<string, unknown>;
  }>) {
    const stage = TOOL_STAGES[tool.name];
    assert.deepEqual(tool._meta, stage ? { [STAGE_META_KEY]: stage } : undefined, `${tool.name}`);
  }
});

test("each tool publishes a schema and a read-only or mutating annotation", async () => {
  const { body } = await call("tools/list");
  const tools: Array<{
    name: string;
    inputSchema?: unknown;
    annotations?: { readOnlyHint?: boolean };
  }> = body.result.tools;

  const traces = tools.find((tool) => tool.name === "list_traces");
  assert.ok(traces?.inputSchema, "a client needs the schema to build a call");
  assert.equal(traces?.annotations?.readOnlyHint, true);

  const write = tools.find((tool) => tool.name === "create_skill");
  assert.equal(write?.annotations?.readOnlyHint, false, "writes must not claim to be read-only");
});

test("each tool carries the annotations the Claude directory reviews", async () => {
  const { body } = await call("tools/list");
  const tools: Array<{
    name: string;
    title?: string;
    annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean };
  }> = body.result.tools;

  for (const tool of tools) {
    assert.ok(tool.annotations?.title, `${tool.name} needs an annotations title`);
    assert.equal(tool.annotations?.title, tool.title, `${tool.name} has one title`);
    assert.equal(
      tool.annotations?.destructiveHint,
      tool.annotations?.readOnlyHint ? undefined : true,
      `${tool.name}: every write prompts, a read does not claim the hint`,
    );
  }
});

test("no tool description tells the model what to do first", async () => {
  const { body } = await call("tools/list");
  for (const tool of body.result.tools as Array<{ name: string; description: string }>) {
    assert.doesNotMatch(tool.description, /\bcall (this|it) first\b/i, tool.name);
  }
});

test("calling a tool runs its operation and reports failures in-band", async () => {
  const { response, body } = await call("tools/call", {
    name: "get_skill",
    arguments: { skillId: "11111111-1111-4111-8111-111111111111" },
  });

  // JSON-RPC succeeds; the tool result carries the domain failure, which is
  // what lets the model read and react to it.
  assert.equal(response.status, 200);
  assert.equal(body.result.isError, true);
  assert.ok(body.result.structuredContent.error);
});

test("the key __proto__ in a request, at any depth, is refused before the tool runs", async () => {
  const handler = createMcpRouteHandler(deps());
  for (const args of ['{"__proto__":{}}', '{"filters":{"properties":{"__proto__":["x"]}}}']) {
    const response = await handler(
      new Request("https://cloud.ratel.sh/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer rtl_test" },
        body: `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_flag_status","arguments":${args}}}`,
      }),
    );
    assert.equal(response.status, 400, args);
    const body = await response.json();
    assert.match(JSON.stringify(body), /__proto__/, args);
  }
});

test("an unregistered tool name is refused by the transport", async () => {
  const { body } = await call("tools/call", { name: "no_such_tool", arguments: {} });

  assert.ok(body.error || body.result?.isError, "must not silently succeed");
});

test("a notification is accepted with no body", async () => {
  const { response } = await call("notifications/initialized", {}, null);

  assert.equal(response.status, 202);
});

test("a missing credential is rejected before any protocol work", async () => {
  const handler = createMcpRouteHandler(
    deps({
      authenticate: async () => ({
        ok: false,
        error: new McpOperationError("unauthorized", "Missing credential."),
      }),
    }),
  );
  const response = await handler(rpc("tools/list"));

  assert.equal(response.status, 401);
  assert.match(response.headers.get("www-authenticate") ?? "", /Bearer/);
});

/**
 * Nothing is behind a flag any more, the endpoint included. Every caller that
 * authenticates gets in; which projects it can then reach is still decided per
 * call, by its key or by its memberships.
 */
test("every authenticated caller reaches the endpoint, with no flag to switch it on", async () => {
  const member: McpAuthContext = {
    kind: "oauth",
    externalUserId: "user_123",
    userId: "u1",
    memberships: [
      {
        organizationId: "org-1",
        role: "admin",
        organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
      },
    ],
  };

  for (const caller of [auth, member]) {
    const handler = createMcpRouteHandler(
      deps({ authenticate: async () => ({ ok: true, auth: caller }) }),
    );
    const response = await handler(rpc("tools/list"));
    const body = await response.json();

    assert.equal(response.status, 200, `a ${caller.kind} caller must get in`);
    assert.ok(body.result.tools.length > 0);
  }
});

/**
 * Kept because a client that connected before the flags were retired still
 * holds it in its cached tool list (compatibility.test.ts pins the name). The
 * answer is now fixed, and it must stay an answer rather than an error.
 */
test("get_flag_status lists every live flag, and still answers when one cannot be decided", async () => {
  const { response, body } = await call("tools/call", { name: "get_flag_status", arguments: {} });

  assert.equal(response.status, 200);
  assert.ok(!body.result.isError, "an undecidable flag reads null; the tool must not fail");
  const keys = body.result.structuredContent.data.flags
    .map((flag: { key: string }) => flag.key)
    .sort();
  // Owned: the deployment's configured switches, not upstream's flag service.
  assert.deepEqual(keys, [
    "agentConnect",
    "fixRequests",
    "hallucinationDetection",
    "healthFixedWindow",
    "isometricMap",
    "mcpApps",
    "piiRedaction",
    "rankingCatalogDrift",
    "sentimentAnalysis",
    "sessionIssueModel",
    "sessionIssues",
    "unifiedRunStatus",
  ]);
});

test("an exhausted rate limit returns 429 with Retry-After", async () => {
  const limiter = createTokenBucketRateLimiter({ limitPerMinute: 1, burst: 1 });
  const handler = createMcpRouteHandler(deps({ perKeyLimiter: limiter }));

  await handler(rpc("tools/list"));
  const response = await handler(rpc("tools/list"));

  assert.equal(response.status, 429);
  assert.ok(response.headers.get("retry-after"));
});

/**
 * The limits of one caller's project and organization sit before the process-wide ceiling: a
 * request they refuse takes nothing from it. The clock stands still, so no bucket refills.
 */
function tenantHandler(overrides: Partial<McpRouteDeps> = {}) {
  const still = { now: () => 0 };
  const handler = createMcpRouteHandler(
    deps({
      authenticate: async (request) => {
        const [organization, project, key] = (request.headers.get("x-test-caller") ?? "").split(
          "/",
        );
        return {
          ok: true,
          auth: {
            kind: "api-key",
            projectId: `project-${organization}-${project}`,
            apiKeyId: `key-${organization}-${project}-${key}`,
            scopes: ["*"],
            organization: {
              id: `org-${organization}`,
              slug: `${organization}`,
              effectivePlan: "pro",
            },
          },
        };
      },
      perKeyLimiter: createTokenBucketRateLimiter({ limitPerMinute: 60, burst: 120, ...still }),
      projectLimiter: createTokenBucketRateLimiter({ limitPerMinute: 180, burst: 300, ...still }),
      organizationLimiter: createTokenBucketRateLimiter({
        limitPerMinute: 300,
        burst: 450,
        ...still,
      }),
      globalLimiter: createTokenBucketRateLimiter({ limitPerMinute: 600, burst: 900, ...still }),
      ...overrides,
    }),
  );
  /** One notification of this caller (`organization/project/key`): the status of its answer. */
  return async (caller: string): Promise<number> => {
    const request = rpc("notifications/initialized", {}, null);
    request.headers.set("x-test-caller", caller);
    return (await handler(request)).status;
  };
}

test("the keys of one project reach the project's limit, and a caller of another organization still gets through", async () => {
  const send = tenantHandler();
  const statuses: number[] = [];
  // 20 keys, each under its own limit of 120.
  for (let key = 0; key < 20; key += 1)
    for (let n = 0; n < 60; n += 1) statuses.push(await send(`acme/agent/${key}`));

  assert.equal(statuses.filter((status) => status === 202).length, 300, "the project's burst");
  assert.equal(statuses.filter((status) => status === 429).length, 900);
  assert.equal(await send("globex/agent/0"), 202);
});

test("the projects of one organization reach the organization's limit, and another organization still gets through", async () => {
  const send = tenantHandler();
  const statuses: number[] = [];
  // 5 projects of 3 keys each: every key and every project stays under its own limit.
  for (let project = 0; project < 5; project += 1)
    for (let key = 0; key < 3; key += 1)
      for (let n = 0; n < 100; n += 1) statuses.push(await send(`acme/${project}/${key}`));

  assert.equal(statuses.filter((status) => status === 202).length, 450, "the organization's burst");
  // The refused requests took nothing from the process-wide limit: a second organization has
  // its own whole burst.
  let passed = 0;
  for (let project = 0; project < 5; project += 1)
    for (let key = 0; key < 3; key += 1)
      for (let n = 0; n < 30; n += 1)
        if ((await send(`globex/${project}/${key}`)) === 202) passed += 1;
  assert.equal(passed, 450);
});

test("a request over the project's limit is counted with its scope", async () => {
  const events: Array<Record<string, unknown>> = [];
  const send = tenantHandler({
    projectLimiter: createTokenBucketRateLimiter({ limitPerMinute: 1, burst: 1, now: () => 0 }),
    trackServerEvent: (async (
      _name: string,
      _context: unknown,
      properties: Record<string, unknown>,
    ) => {
      events.push(properties);
    }) as never,
  });

  assert.equal(await send("acme/agent/0"), 202);
  assert.equal(await send("acme/agent/1"), 429);
  assert.equal(events.at(-1)?.scope, "per_project");
});

test("a browser sign-in of one organization shares the organization's limit", async () => {
  const member = (user: string): McpAuthContext => ({
    kind: "oauth",
    externalUserId: user,
    userId: user,
    memberships: [
      {
        organizationId: "org-1",
        role: "member",
        organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
      },
    ],
  });
  let caller = member("user_1");
  const handler = createMcpRouteHandler(
    deps({
      authenticate: async () => ({ ok: true, auth: caller }),
      organizationLimiter: createTokenBucketRateLimiter({ limitPerMinute: 1, burst: 1 }),
    }),
  );
  const send = async () => (await handler(rpc("notifications/initialized", {}, null))).status;

  assert.equal(await send(), 202);
  caller = member("user_2");
  assert.equal(await send(), 429);
  // The key of the same organization shares it too.
  caller = auth;
  assert.equal(await send(), 429);
});

test("malformed JSON gets the reserved parse-error code", async () => {
  const handler = createMcpRouteHandler(deps());
  const response = await handler(
    new Request("https://cloud.ratel.sh/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer rtl_test" },
      body: "{not json",
    }),
  );
  const body = await response.json();

  assert.equal(body.error.code, -32700);
});

test("an oversized batch is refused rather than amplified", async () => {
  const handler = createMcpRouteHandler(deps());
  const response = await handler(
    new Request("https://cloud.ratel.sh/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer rtl_test" },
      body: JSON.stringify(
        Array.from({ length: 6 }, (_, index) => ({
          jsonrpc: "2.0",
          id: index,
          method: "tools/list",
        })),
      ),
    }),
  );

  assert.equal(response.status, 400);
});

test("GET and DELETE explain that this endpoint is stateless", async () => {
  const response = methodNotAllowed();
  const body = await response.json();

  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST");
  assert.match(body.message, /stateless/);
});

/**
 * A real client got HTTP 500 here after a successful browser sign-in, because
 * token verification went through the identity provider's `auth()`, which
 * throws when it cannot find its middleware in the request. The client reported
 * "Got new credentials, but reconnecting failed" and stopped, since a server
 * error is not something it can re-authenticate its way out of.
 */
test("an exception while verifying a credential is a 401, never a 500", async () => {
  const handler = createMcpRouteHandler(
    deps({
      authenticate: async () => {
        throw new Error("auth() was called but the provider can't detect its middleware()");
      },
    }),
  );
  const response = await handler(rpc("tools/list"));
  const body = await response.json();

  assert.equal(response.status, 401, "a client can act on 401; it cannot act on 500");
  assert.equal(body.error, "unauthorized");
  assert.ok(!body.message.includes("middleware"), "internal detail must not reach the client");
});

test("the 401 from a failed verification still advertises where to authenticate", async () => {
  const handler = createMcpRouteHandler(
    deps({
      authenticate: async () => {
        throw new Error("boom");
      },
    }),
  );
  const response = await handler(rpc("tools/list"));

  // Without this the client has a 401 and nowhere to go, which is the same
  // dead end as having no challenge at all.
  assert.match(
    response.headers.get("www-authenticate") ?? "",
    /resource_metadata="[^"]+\/\.well-known\/oauth-protected-resource\/api\/mcp"/,
  );
});

/**
 * Rejecting a bad credential is not free work, and until this budget existed
 * nothing metered it. An `rtl_` guess costs a database lookup; anything else is
 * treated as a Clerk token and costs an outbound call to Clerk. Both were
 * reachable by anyone, at any rate, with no credential at all.
 */
function anonymousRequest(address = "203.0.113.9"): Request {
  return new Request("https://cloud.ratel.sh/api/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer rtl_wrong",
      "x-forwarded-for": address,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
}

const rejected: McpRouteDeps["authenticate"] = async () => ({
  ok: false,
  error: new McpOperationError("unauthorized", "Invalid, expired, or revoked API key."),
});

test("repeated bad credentials stop reaching the authenticator at all", async () => {
  let attempts = 0;
  const handler = createMcpRouteHandler(
    deps({
      authenticate: async (...args) => {
        attempts += 1;
        return rejected(...args);
      },
      credentialLimiter: createTokenBucketRateLimiter({ limitPerMinute: 60, burst: 2 }),
    }),
  );

  assert.equal((await handler(anonymousRequest())).status, 401);
  assert.equal((await handler(anonymousRequest())).status, 401);
  const throttled = await handler(anonymousRequest());

  assert.equal(throttled.status, 429);
  assert.ok(throttled.headers.get("retry-after"));
  assert.equal(attempts, 2, "the third attempt must not cost a credential lookup");
});

test("the failure budget is per address, so one attacker cannot lock others out", async () => {
  const handler = createMcpRouteHandler(
    deps({
      authenticate: rejected,
      credentialLimiter: createTokenBucketRateLimiter({ limitPerMinute: 60, burst: 1 }),
    }),
  );

  await handler(anonymousRequest("203.0.113.9"));
  assert.equal((await handler(anonymousRequest("203.0.113.9"))).status, 429);
  assert.equal(
    (await handler(anonymousRequest("198.51.100.4"))).status,
    401,
    "a different address must still get a real answer",
  );
});

test("successful calls are never charged to the failure budget", async () => {
  // A busy office behind one NAT address would otherwise throttle itself out
  // of a surface it is authenticating to correctly every time.
  const handler = createMcpRouteHandler(
    deps({ credentialLimiter: createTokenBucketRateLimiter({ limitPerMinute: 60, burst: 1 }) }),
  );

  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await handler(rpc("tools/list"))).status, 200);
  }
});

test("a refusal before dispatch is still counted, not just the ones after it", async () => {
  const events: Array<{ name: string; properties: Record<string, unknown> }> = [];
  const handler = createMcpRouteHandler(
    deps({
      perKeyLimiter: createTokenBucketRateLimiter({ limitPerMinute: 1, burst: 1 }),
      trackServerEvent: (async (
        name: string,
        _context: unknown,
        properties: Record<string, unknown>,
      ) => {
        events.push({ name, properties });
      }) as never,
    }),
  );

  await handler(rpc("tools/list"));
  await handler(rpc("tools/list"));

  const denial = events.find((event) => event.name === "mcp_operation_denied");
  assert.ok(denial, "a rate-limited request must reach the denial dashboard");
  assert.equal(denial.properties.outcome, "rate_limited");
  assert.equal(denial.properties.stage, "transport");
  assert.equal(denial.properties.scope, "per_credential");
});

test("an unconfigured database does not spend the caller's failure budget", async () => {
  // Refused before any lookup, so it costs us nothing and must cost them
  // nothing: replacing "database not configured" with "you have retried too
  // often" would blame the caller for our outage.
  const handler = createMcpRouteHandler(
    deps({
      authenticate: async () => ({
        ok: false,
        error: new McpOperationError("unavailable", "Not available. Database not configured."),
      }),
      credentialLimiter: createTokenBucketRateLimiter({ limitPerMinute: 60, burst: 1 }),
    }),
  );

  await handler(anonymousRequest());
  const second = await handler(anonymousRequest());

  assert.equal(second.status, 503);
  assert.equal((await second.json()).error, "unavailable");
});
