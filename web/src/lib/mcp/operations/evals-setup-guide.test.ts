import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { type DispatchSuccess, dispatchOperation } from "@/lib/mcp/dispatch";
import { assembleOperations } from "@/lib/mcp/operations";
import { buildRegistry } from "@/lib/mcp/registry";
import { apiKeyPolicy } from "@/lib/platform/api-keys/policy";
import { BEARER_ROUTE_SCOPES } from "@/lib/platform/api-keys/routes";
import type { KeyAccess } from "@/lib/views/evals/experiments-api";
import { handleSetupGuideByKey } from "@/lib/views/evals/runs-api";
import { EVALS_SETUP_GUIDE } from "@/lib/views/evals/setup-guide";
import { type EvalsOperationDeps, evalsOperations } from "./evals";

/**
 * One guide from an agent to a pinned baseline: the MCP tool and the HTTP route return the same
 * text, every tool it names exists, and it names secrets without ever asking for a value.
 */
const PROJECT = "11111111-1111-4111-8111-111111111111";
const auth: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["mcp:read", "evals:read"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};

function readGuideTool(enabled = true) {
  const deps = { enabled: async () => enabled } as unknown as EvalsOperationDeps;
  return dispatchOperation(
    "evals_setup_guide",
    {},
    { registry: buildRegistry(evalsOperations(deps)), auth },
  );
}

function keyAccess(enabled = true): KeyAccess {
  return {
    offForAll: () => false,
    authenticate: async () => ({
      ok: true,
      projectId: PROJECT,
      apiKeyId: "key-1",
      policy: apiKeyPolicy(["evals:read"]),
      rateLimitPerMinute: null,
    }),
    enabled: async () => enabled,
    organizationIdOf: async () => "org-1",
  };
}

test("evals_setup_guide is read-only and listed only with the evals flag", () => {
  const on = assembleOperations({ evals: true }).find(({ id }) => id === "evals_setup_guide");
  assert.ok(on, "listed with evals on");
  assert.equal(on.mutates, false);
  assert.equal(on.apiKeyScope, "evals:read");
  const off = assembleOperations({ evals: false }).map(({ id }) => id);
  assert.ok(!off.includes("evals_setup_guide"), "not listed with evals off");
});

test("the tool and GET /api/v1/evals/setup-guide return the same text", async () => {
  const result = await readGuideTool();
  assert.equal(result.ok, true, JSON.stringify(result));
  const { guide } = (result as DispatchSuccess & { data: { guide: string } }).data;
  const response = await handleSetupGuideByKey(keyAccess());
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/markdown/);
  assert.equal(await response.text(), guide);
  assert.equal(guide, EVALS_SETUP_GUIDE);
});

test("with evals off, the tool is refused and the route is not found", async () => {
  const result = await readGuideTool(false);
  assert.equal(result.ok, false);
  assert.equal((await handleSetupGuideByKey(keyAccess(false))).status, 404);
});

test("the route needs evals:read and is wired to its scope", () => {
  assert.equal(BEARER_ROUTE_SCOPES["GET /api/v1/evals/setup-guide"], "evals:read");
  const source = readFileSync(
    new URL("../../../app/api/v1/evals/setup-guide/route.ts", import.meta.url),
    "utf8",
  );
  assert.ok(source.includes('BEARER_ROUTE_SCOPES["GET /api/v1/evals/setup-guide"]'));
});

test("every tool id the guide names exists in the registry", () => {
  const ids = new Set(assembleOperations({ evals: true }).map(({ id }) => id));
  const named = [...EVALS_SETUP_GUIDE.matchAll(/`([a-z][a-z0-9]*(?:_[a-z0-9]+)+)`/g)].map(
    ([, id]) => id ?? "",
  );
  assert.ok(named.length >= 12, `the guide names its tools (${named.join(", ")})`);
  // Run error codes the guide quotes, which look like tool ids and are not.
  const codes = new Set(["no_fake"]);
  for (const id of named) {
    if (codes.has(id)) assert.ok(!ids.has(id), `${id} is a code, not a tool`);
    else assert.ok(ids.has(id), `${id} is no tool`);
  }
  for (const step of [
    "list_traces",
    "evals_create_dataset",
    "evals_add_dataset_row",
    "evals_create",
    "evals_start_run",
    "evals_get_run",
    "evals_pin_baseline",
    "evals_compare",
  ]) {
    assert.ok(named.includes(step), `the guide names ${step}`);
  }
});

test("the guide names the package of the ratel commands and its first version", () => {
  assert.ok(EVALS_SETUP_GUIDE.includes("`@ratel-ai/cli`, version 0.4.0 or later"));
  assert.ok(EVALS_SETUP_GUIDE.includes("`npx @ratel-ai/cli init`"));
});

test("the guide keeps its order, from the adapter to a comparison with the baseline", () => {
  const order = [
    "Lift the agent out of its app",
    "`serve(createAgent(deps), { fakes })`",
    "## 2. Run `ratel init`",
    "## 3. Run `ratel doctor`",
    "Secrets section",
    "`RATEL_API_KEY`",
    "Run `ratel push`",
    "`evals_create_dataset`",
    "`evals_create`",
    "`evals_start_run`",
    "`evals_pin_baseline`",
    "`evals_compare`",
  ];
  const at = order.map((mark) => EVALS_SETUP_GUIDE.indexOf(mark));
  for (const [n, index] of at.entries()) assert.ok(index >= 0, `${order[n]} is in the guide`);
  assert.deepEqual(
    at,
    [...at].sort((a, b) => a - b),
    "the steps are in order",
  );
});

test("the guide names environment variables and never asks for a secret value", () => {
  assert.match(EVALS_SETUP_GUIDE, /`OPENAI_API_KEY`/);
  assert.match(EVALS_SETUP_GUIDE, /Never ask for a value/);
  assert.doesNotMatch(
    EVALS_SETUP_GUIDE,
    /\b(paste|send me|give me|enter)\b[^.]*\b(key|secret|token)\b/i,
  );
});

test("the dataset step names content:read next to the evals scopes, as a person's step", () => {
  const start = EVALS_SETUP_GUIDE.indexOf("## 7. Build a dataset from recent traces");
  assert.ok(start >= 0, "the dataset step is in the guide");
  const end = EVALS_SETUP_GUIDE.indexOf("\n## ", start + 1);
  const step = EVALS_SETUP_GUIDE.slice(start, end < 0 ? undefined : end);
  // A key made with the evals scopes alone cannot copy a turn (the Otto proof stopped there).
  for (const scope of ["`evals:read`", "`evals:write`", "`content:read`"]) {
    assert.ok(step.includes(scope), `the dataset step names ${scope}`);
  }
  assert.match(step, /person/i, "a person grants it, as with the secrets");
  assert.match(step, /Settings/, "and where: project Settings");
});

test("the key step names each scope that the sandbox push and evals routes check, and no other", () => {
  const checked = Object.entries(BEARER_ROUTE_SCOPES)
    .filter(([route]) => /^[A-Z]+ \/api\/v1\/(sandboxes|evals)(\/|$)/.test(route))
    .map(([, scope]) => scope);
  const step = /\n## 5\. A person makes the project key\n([\s\S]*?)\n## /.exec(
    EVALS_SETUP_GUIDE,
  )?.[1];
  assert.ok(step, "the key step is in the guide, before the push");
  // The list of the scopes only: the text after it names the scopes of a connect code too.
  const named = [...step.matchAll(/^ {2}- .*\(`([a-z_]+:[a-z]+)`\)$/gm)].map(([, scope]) => scope);
  assert.deepEqual(named.sort(), [...new Set(checked)].sort());
  for (const name of ["`RATEL_API_KEY`", "`RATEL_BASE_URL`", "/api/v1", "Settings › API keys"]) {
    assert.ok(step.includes(name), `the key step names ${name}`);
  }
  assert.match(step, /`ratel connect`[^.]*only sends traces/);
});
