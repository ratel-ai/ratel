import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { mcpAppsFlagSubject } from "./apps/flag";
import { authDistinctId, authOrganizationId, isProjectBound, type McpAuthContext } from "./auth";
import { dispatchOperation } from "./dispatch";
import { credentialMayReadContent, mayReadContent } from "./operations/content-access";
import { mcpActor } from "./operations/health";
import { buildRegistry, type McpOperation } from "./registry";

/** The project agent's identity (ADR-0014): bound to its project, never organization-wide. */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT = "22222222-2222-4222-8222-222222222222";

const agentAuth: McpAuthContext = {
  kind: "project-agent",
  projectId: PROJECT,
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
    params: z.object({ projectId: z.string().uuid().optional() }),
    async execute(ctx) {
      return { data: { projectId: ctx.projectId, organizationId: ctx.organizationId } };
    },
    ...overrides,
  } as McpOperation;
}

const notOnHold = async () => false;

test("the project agent runs a project-scope operation of its own project", async () => {
  const result = await dispatchOperation(
    "demo_op",
    {},
    { registry: buildRegistry([op()]), auth: agentAuth, onHold: notOnHold },
  );
  assert.ok(result.ok);
  assert.deepEqual(result.data, { projectId: PROJECT, organizationId: "org-1" });
});

test("the project agent names its own project and still runs", async () => {
  const result = await dispatchOperation(
    "demo_op",
    { projectId: PROJECT },
    { registry: buildRegistry([op()]), auth: agentAuth, onHold: notOnHold },
  );
  assert.ok(result.ok);
});

test("the project agent is refused for another project, and the operation does not run", async () => {
  let ran = false;
  const operation = op({
    async execute() {
      ran = true;
      return { data: null };
    },
  });
  const result = await dispatchOperation(
    "demo_op",
    { projectId: OTHER_PROJECT },
    { registry: buildRegistry([operation]), auth: agentAuth, onHold: notOnHold },
  );
  assert.ok(!result.ok);
  assert.equal(result.error, "forbidden");
  assert.equal(ran, false);
});

test("the project agent is refused for an organization-scope operation", async () => {
  let ran = false;
  const operation = op({
    scope: "organization",
    async execute() {
      ran = true;
      return { data: null };
    },
  });
  const result = await dispatchOperation(
    "demo_op",
    {},
    { registry: buildRegistry([operation]), auth: agentAuth, onHold: notOnHold },
  );
  assert.ok(!result.ok);
  assert.equal(result.error, "forbidden");
  assert.match(result.message, /organization/);
  assert.equal(ran, false);
});

test("the project agent resolves flags with actor project:<id>, as a project key does", () => {
  assert.equal(mcpActor(agentAuth, PROJECT), `project:${PROJECT}`);
  assert.equal(authDistinctId(agentAuth), `project:${PROJECT}`);
  assert.deepEqual(mcpAppsFlagSubject(agentAuth), {
    organizationId: "org-1",
    projectId: PROJECT,
    actor: `project:${PROJECT}`,
  });
  assert.equal(authOrganizationId(agentAuth), "org-1");
  assert.equal(isProjectBound(agentAuth), true);
});

test("the project agent may read captured text only where the project opted in", async () => {
  assert.equal(credentialMayReadContent(agentAuth), true);
  const ctx = { auth: agentAuth, projectId: PROJECT };
  assert.equal(await mayReadContent(ctx, { contentOptIn: async () => true }), true);
  assert.equal(await mayReadContent(ctx, { contentOptIn: async () => false }), false);
});
