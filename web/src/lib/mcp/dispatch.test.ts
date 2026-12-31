import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import type { McpAuthContext } from "./auth";
import { dispatchOperation, type ProjectOwnerLookup, resolveScope } from "./dispatch";
import { McpOperationError } from "./errors";
import { buildRegistry, defineOperation, type McpOperation } from "./registry";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT = "22222222-2222-4222-8222-222222222222";

const apiKeyAuth: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};

function op(overrides: Partial<McpOperation> = {}): McpOperation {
  return {
    id: "demo_op",
    domain: "catalog",
    title: "Demo",
    description: "demo operation",
    scope: "project",
    mutates: false,
    contentAccess: "none",
    params: z.object({
      projectId: z.string().uuid().optional(),
      count: z.number().int().min(1).optional(),
    }),
    async execute(ctx) {
      return { data: { projectId: ctx.projectId } };
    },
    ...overrides,
  } as McpOperation;
}

function registryOf(...operations: McpOperation[]) {
  return buildRegistry(operations.length ? operations : [op()]);
}

test("a known operation runs and the project is pre-filled from the key", async () => {
  const result = await dispatchOperation(
    "demo_op",
    {},
    {
      registry: registryOf(),
      auth: apiKeyAuth,
    },
  );

  assert.ok(result.ok);
  assert.deepEqual(result.data, { projectId: PROJECT });
});

test("an unknown operation is refused rather than silently doing nothing", async () => {
  const result = await dispatchOperation(
    "demo_ops",
    {},
    {
      registry: registryOf(),
      auth: apiKeyAuth,
    },
  );

  assert.ok(!result.ok);
  assert.equal(result.error, "unknown_operation");
  assert.match(result.message, /tools\/list/);
});

test("a foreign projectId is refused rather than silently redirected", async () => {
  const result = await dispatchOperation(
    "demo_op",
    { projectId: OTHER_PROJECT },
    { registry: registryOf(), auth: apiKeyAuth },
  );

  assert.ok(!result.ok);
  assert.equal(result.error, "forbidden");
});

test("invalid params are rejected with per-field issues", async () => {
  const result = await dispatchOperation(
    "demo_op",
    { count: 0 },
    {
      registry: registryOf(),
      auth: apiKeyAuth,
    },
  );

  assert.ok(!result.ok);
  assert.equal(result.error, "invalid_params");
  assert.equal(result.issues?.[0]?.path, "count");
});

test("params with the key __proto__ are refused, at any depth, before the operation runs", async () => {
  let ran = 0;
  const filtered = op({
    params: z.object({
      projectId: z.string().uuid().optional(),
      filters: z.object({ properties: z.record(z.string(), z.array(z.string())) }).optional(),
    }),
    async execute() {
      ran += 1;
      return { data: {} };
    },
  });
  const call = (params: unknown) =>
    dispatchOperation("demo_op", params as Record<string, unknown>, {
      registry: registryOf(filtered),
      auth: apiKeyAuth,
    });
  assert.ok((await call({ filters: { properties: { plan: ["pro"] } } })).ok);
  for (const text of [
    '{"filters":{"properties":{"__proto__":["x"]}}}',
    '{"filters":{"__proto__":{"properties":{}}}}',
    '{"__proto__":{}}',
  ]) {
    const result = await call(JSON.parse(text));
    assert.ok(!result.ok, text);
    assert.equal(result.error, "invalid_params");
    assert.match(result.message, /"__proto__" is a reserved name/);
  }
  assert.equal(ran, 1);
});

test("an operation error surfaces its own code", async () => {
  const failing = op({
    id: "missing_op",
    async execute() {
      throw new McpOperationError("not_found", "No skill found.");
    },
  });
  const result = await dispatchOperation(
    "missing_op",
    {},
    {
      registry: registryOf(failing),
      auth: apiKeyAuth,
    },
  );

  assert.ok(!result.ok);
  assert.equal(result.error, "not_found");
});

test("an unexpected error is logged and reported opaquely", async () => {
  const errors: unknown[] = [];
  const failing = op({
    id: "boom_op",
    async execute() {
      throw new Error("connection string postgres://user:pw@host/db");
    },
  });

  const result = await dispatchOperation(
    "boom_op",
    {},
    {
      registry: registryOf(failing),
      auth: apiKeyAuth,
      logger: {
        error: (fields: unknown) => errors.push(fields),
        info: () => {},
      } as never,
    },
  );

  assert.ok(!result.ok);
  assert.equal(result.error, "internal");
  assert.ok(!result.message.includes("postgres://"), "must not leak the cause");
  assert.equal(errors.length, 1);
});

test("a statement timeout becomes a retryable timeout code", async () => {
  const failing = op({
    id: "slow_op",
    async execute() {
      throw Object.assign(new Error("canceling statement"), { code: "57014" });
    },
  });

  const result = await dispatchOperation(
    "slow_op",
    {},
    {
      registry: registryOf(failing),
      auth: apiKeyAuth,
    },
  );

  assert.ok(!result.ok);
  assert.equal(result.error, "timeout");
});

test("outcomes are reported once per dispatch for analytics", async () => {
  const outcomes: string[] = [];
  await dispatchOperation(
    "demo_op",
    {},
    {
      registry: registryOf(),
      auth: apiKeyAuth,
      onOutcome: (outcome) => outcomes.push(outcome.code),
    },
  );

  assert.deepEqual(outcomes, ["ok"]);
});

test("scope none does not require or resolve a project", () => {
  const scope = resolveScope(apiKeyAuth, op({ scope: "none" }), undefined);
  assert.equal(scope.projectId, "");
});

test("an oauth caller must name the project explicitly", () => {
  const oauth: McpAuthContext = {
    kind: "oauth",
    externalUserId: "user_123",
    userId: "u1",
    memberships: [],
  };

  assert.throws(
    () => resolveScope(oauth, op(), undefined),
    (error: unknown) => {
      assert.ok(error instanceof McpOperationError);
      assert.equal(error.code, "invalid_params");
      return true;
    },
  );
});

/**
 * OAuth callers reach many projects, so a token proves identity and never
 * access. These pin that membership decides, and that a probe cannot learn
 * which project ids exist in other tenants.
 */
const oauthAuth: McpAuthContext = {
  kind: "oauth",
  externalUserId: "user_123",
  userId: "u1",
  memberships: [
    {
      organizationId: "org-mine",
      role: "admin",
      organization: { id: "org-mine", slug: "mine", effectivePlan: "pro" },
    },
  ],
};

const ownedByMine: ProjectOwnerLookup = async () => ({ organizationId: "org-mine" });
const ownedByOther: ProjectOwnerLookup = async () => ({ organizationId: "org-theirs" });
const missing: ProjectOwnerLookup = async () => null;

test("an oauth caller reaches a project in an organization they belong to", async () => {
  const result = await dispatchOperation(
    "demo_op",
    { projectId: PROJECT },
    { registry: registryOf(), auth: oauthAuth, projectOwner: ownedByMine },
  );

  assert.ok(result.ok);
  assert.deepEqual(result.data, { projectId: PROJECT });
});

test("a project in someone else's organization is not_found, never forbidden", async () => {
  const result = await dispatchOperation(
    "demo_op",
    { projectId: PROJECT },
    { registry: registryOf(), auth: oauthAuth, projectOwner: ownedByOther },
  );

  assert.ok(!result.ok);
  // `forbidden` would confirm the id exists, turning this into an oracle.
  assert.equal(result.error, "not_found");
});

test("a project that does not exist is indistinguishable from one you cannot see", async () => {
  const mine = await dispatchOperation(
    "demo_op",
    { projectId: PROJECT },
    { registry: registryOf(), auth: oauthAuth, projectOwner: missing },
  );
  const theirs = await dispatchOperation(
    "demo_op",
    { projectId: PROJECT },
    { registry: registryOf(), auth: oauthAuth, projectOwner: ownedByOther },
  );

  assert.ok(!mine.ok);
  assert.ok(!theirs.ok);
  assert.deepEqual(
    { error: mine.error, message: mine.message },
    { error: theirs.error, message: theirs.message },
  );
});

test("an api-key caller skips the ownership lookup entirely", async () => {
  let looked = false;
  const result = await dispatchOperation(
    "demo_op",
    {},
    {
      registry: registryOf(),
      auth: apiKeyAuth,
      projectOwner: async () => {
        looked = true;
        return { organizationId: "org-1" };
      },
    },
  );

  assert.ok(result.ok);
  assert.equal(looked, false, "the key already names its one project");
});

/**
 * Writes have no switch of their own any more. Nothing in the product is behind
 * a flag, so a caller that may act on a project may also change it: a key on its
 * one project, a member on their organization's. Membership still decides, the
 * same way it does for a read.
 */
const writeOperation = defineOperation({
  id: "test_write",
  domain: "writes",
  title: "Test write",
  description: "A mutating operation, for write tests.",
  scope: "project",
  mutates: true,
  contentAccess: "none",
  params: z.object({ projectId: z.string().uuid().optional() }),
  async execute() {
    return { data: { wrote: true } };
  },
});

const writeRegistry = buildRegistry([writeOperation]);

test("a write runs for every caller, with no write switch to turn on first", async () => {
  const viaKey = await dispatchOperation(
    "test_write",
    {},
    {
      registry: writeRegistry,
      auth: apiKeyAuth,
    },
  );
  const viaMember = await dispatchOperation(
    "test_write",
    { projectId: PROJECT },
    { registry: writeRegistry, auth: oauthAuth, projectOwner: ownedByMine },
  );

  assert.ok(viaKey.ok, "a key that can read its project can also write to it");
  assert.deepEqual(viaKey.data, { wrote: true });
  assert.ok(viaMember.ok, "a member needs nothing for a write that a read does not need");
  assert.deepEqual(viaMember.data, { wrote: true });
});

test("a write is still counted as a mutation, so the dashboard can tell it from a read", async () => {
  const outcomes: Array<{ code: string; mutates: boolean }> = [];
  await dispatchOperation(
    "test_write",
    {},
    {
      registry: writeRegistry,
      auth: apiKeyAuth,
      onOutcome: (outcome) => outcomes.push({ code: outcome.code, mutates: outcome.mutates }),
    },
  );

  assert.deepEqual(outcomes, [{ code: "ok", mutates: true }]);
});

// RC-585: each tool checks the key's own scope.

const readOnlyKey: McpAuthContext = { ...apiKeyAuth, scopes: ["mcp:read"] };

test("a read-only key runs a read tool", async () => {
  const result = await dispatchOperation(
    "demo_op",
    {},
    { registry: registryOf(), auth: readOnlyKey },
  );
  assert.ok(result.ok);
});

test("a read-only key is refused a write tool before it runs, with the missing scope named", async () => {
  let ran = false;
  const write = op({
    id: "demo_write",
    mutates: true,
    async execute() {
      ran = true;
      return { data: null };
    },
  });
  const result = await dispatchOperation(
    "demo_write",
    {},
    { registry: registryOf(write), auth: readOnlyKey },
  );

  assert.ok(!result.ok);
  assert.equal(result.error, "forbidden");
  assert.match(result.message, /"mcp:write"/);
  assert.equal(ran, false);
});

test("a key with no MCP scope is refused every tool, read or write", async () => {
  const ingestOnly: McpAuthContext = {
    ...apiKeyAuth,
    scopes: ["ingest:traces", "ingest:logs", "ingest:events"],
  };
  for (const operation of [op(), op({ id: "demo_write", mutates: true })]) {
    const result = await dispatchOperation(
      operation.id,
      {},
      { registry: registryOf(operation), auth: ingestOnly },
    );
    assert.ok(!result.ok, operation.id);
    assert.equal(result.error, "forbidden", operation.id);
  }
});

// The content access of a tool (`contentAccess`): one rule, asked before the tool runs.

const contentKey: McpAuthContext = { ...apiKeyAuth, scopes: ["mcp:read", "content:read"] };
const projectAgent: McpAuthContext = {
  kind: "project-agent",
  projectId: PROJECT,
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};

async function callWith(
  auth: McpAuthContext,
  contentAccess: unknown,
  contentOptIn: () => Promise<boolean>,
) {
  let ran = 0;
  let asked = 0;
  const demo = op({
    contentAccess: contentAccess as McpOperation["contentAccess"],
    async execute() {
      ran += 1;
      return { data: null };
    },
  });
  const result = await dispatchOperation(
    "demo_op",
    { projectId: PROJECT },
    {
      registry: registryOf(demo),
      auth,
      projectOwner: ownedByMine,
      onHold: async () => false,
      contentOptIn: () => {
        asked += 1;
        return contentOptIn();
      },
    },
  );
  return { result, ran, asked };
}

const settingOn = async () => true;
const settingOff = async () => false;

test("a tool that requires content access runs for a key only with its scope and the project setting", async () => {
  assert.ok((await callWith(contentKey, "required", settingOn)).result.ok);

  for (const [auth, setting] of [
    [readOnlyKey, settingOn],
    [readOnlyKey, settingOff],
    [contentKey, settingOff],
    [apiKeyAuth, settingOff],
  ] as const) {
    const { result, ran } = await callWith(auth, "required", setting);
    assert.ok(!result.ok);
    assert.equal(result.error, "forbidden");
    assert.equal(result.reason, "no_content_access");
    assert.match(result.message, /demo_op/);
    assert.match(result.personStep ?? "", /content permission/);
    assert.equal(ran, 0);
  }
});

test("a failed read of the setting refuses the call", async () => {
  const { result, ran } = await callWith(contentKey, "required", async () => {
    throw new Error("statement timeout");
  });
  assert.ok(!result.ok);
  assert.equal(result.reason, "no_content_access");
  assert.equal(ran, 0);
});

test("a tool with no mark follows the rule of a tool that requires content access", async () => {
  const { result } = await callWith(readOnlyKey, undefined, settingOn);
  assert.ok(!result.ok);
  assert.equal(result.reason, "no_content_access");
});

test("a member and the project's agent use every tool, and the setting is not read for them", async () => {
  for (const auth of [oauthAuth, projectAgent]) {
    const { result, asked } = await callWith(auth, "required", settingOff);
    assert.ok(result.ok, auth.kind);
    assert.equal(asked, 0);
  }
});

test("the setting is read only when the answer depends on it", async () => {
  assert.equal((await callWith(contentKey, "none", settingOff)).asked, 0);
  assert.equal((await callWith(contentKey, "checked", settingOff)).asked, 0);
  assert.equal((await callWith(readOnlyKey, "required", settingOff)).asked, 0);
  assert.equal((await callWith(contentKey, "required", settingOn)).asked, 1);
});

test("a tool that calls another gives its caller no more access", async () => {
  const inner = op({ id: "inner_op", contentAccess: "required" });
  const outer = op({
    id: "outer_op",
    contentAccess: "checked",
    execute: async (ctx) => ({ data: await ctx.call?.("inner_op", {}) }),
  });
  const result = await dispatchOperation(
    "outer_op",
    {},
    { registry: registryOf(outer, inner), auth: contentKey, contentOptIn: settingOff },
  );
  assert.ok(result.ok);
  assert.equal((result.data as { reason?: string }).reason, "no_content_access");
});

function operation(id: string): McpOperation {
  return {
    id,
    domain: "catalog",
    title: id,
    description: `does ${id}`,
    scope: "project",
    mutates: false,
    contentAccess: "none",
    params: z.object({}),
    async execute() {
      return { data: null };
    },
  };
}

test("buildRegistry indexes operations by id", () => {
  const registry = buildRegistry([operation("a"), operation("b")]);

  assert.equal(registry.size, 2);
  assert.equal(registry.get("a")?.id, "a");
});

test("a duplicate id throws rather than silently shadowing", () => {
  assert.throws(
    () => buildRegistry([operation("dup"), operation("dup")]),
    /Duplicate MCP operation id: dup/,
  );
});
