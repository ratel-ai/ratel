import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { dispatchOperation } from "@/lib/mcp/dispatch";
import { buildRegistry } from "@/lib/mcp/registry";
import {
  type CodeAgentForSetup,
  type RepositorySetupDeps,
  type SetupLink,
  setupStatus,
} from "@/lib/views/repositories";
import { FakeGitHubApp } from "@/lib/views/repositories/github/fake";
import { type RepositoryOperationDeps, repositoryOperations } from "./repositories";

/**
 * The setup tools through dispatch, on the setup service with in-memory stores and the fake App:
 * the same writes as the console wizard, the same role check, and `setup_completed` once.
 */
const PROJECT = "11111111-1111-4111-8111-111111111111";
const IMAGE = "99999999-9999-4999-8999-999999999991";
const SIMULATED = "99999999-9999-4999-8999-999999999992";
const HEAD = "a".repeat(40);
const fullAccess: McpAuthContext = {
  kind: "api-key",
  projectId: PROJECT,
  apiKeyId: "key-1",
  scopes: ["*"],
  organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
};

let app: FakeGitHubApp;
let link: SetupLink;
let agents: CodeAgentForSetup[];
let keys: Array<{ id: string; keyHash: string; revoked: boolean }>;
let issued: string[];
let events: string[];
let logs: string[];

beforeEach(() => {
  app = new FakeGitHubApp().addRepository(77, {
    id: 4242,
    fullName: "acme/support-agent",
    defaultBranch: "main",
    private: true,
    branches: { main: HEAD },
    commits: { [HEAD]: { "README.md": "hi\n" } },
  });
  link = {
    projectId: PROJECT,
    repositoryId: 4242,
    fullName: "acme/support-agent",
    installationId: 77,
    defaultBranch: "main",
    configPath: "ratel.yaml",
    ciApiKeyId: null,
    setupWorkflows: [],
    granted: true,
  };
  agents = [
    {
      id: IMAGE,
      repositoryId: 4242,
      folder: "agents/support",
      name: "support",
      configPath: null,
      dockerfilePath: "agents/support/Dockerfile",
      sandboxPath: null,
      status: "active",
    },
    {
      id: SIMULATED,
      repositoryId: 4242,
      folder: "agents/triage",
      name: "triage",
      configPath: null,
      dockerfilePath: null,
      sandboxPath: null,
      status: "active",
    },
  ];
  keys = [];
  issued = [];
  events = [];
  logs = [];
});

let setupPullRequestUrl: string | null = null;
let builderAvailable = true;
let heldElsewhere = false;
let keysActAsAdmin = true;

function setupDeps(access: { role: RepositorySetupDeps["role"] }): RepositorySetupDeps {
  return {
    app,
    role: access.role,
    restricted: async () => false,
    link: async (_p, repositoryId) => (repositoryId === link.repositoryId ? { ...link } : null),
    setupHeldElsewhere: async () => heldElsewhere,
    setCiKey: async (_p, _r, keyId, expected) => {
      if (link.ciApiKeyId !== expected) return false;
      link.ciApiKeyId = keyId;
      return true;
    },
    setSetupPullRequest: async (_p, _r, url, workflows) => {
      setupPullRequestUrl = url;
      link.setupWorkflows = workflows;
    },
    keys: {
      refusal: async () => null,
      generate: () => {
        const plaintext = `rtl_test_${issued.length}_secretvalue`;
        issued.push(plaintext);
        return { plaintext, hash: `hash-${issued.length}`, prefix: plaintext.slice(0, 8) };
      },
      insert: async (row) => {
        const id = `key-${keys.length + 1}`;
        keys.push({ id, keyHash: row.keyHash, revoked: false });
        return { id };
      },
      revoke: async (_p, keyId) => {
        const key = keys.find((k) => k.id === keyId);
        if (key) key.revoked = true;
      },
    },
    codeAgent: async (_p, id) => agents.find((a) => a.id === id) ?? null,
    codeAgents: async () => agents,
    setSandboxPath: async (_p, id, path) => {
      const agent = agents.find((a) => a.id === id);
      if (agent) agent.sandboxPath = path;
    },
    builderAvailable: () => builderAvailable,
    queueSimulatedBuild: async () => {},
    setImageSource: async (_p, id, source) => {
      const agent = agents.find((a) => a.id === id);
      if (agent) Object.assign(agent, { sandboxPath: "image", imageSource: source });
    },
    startSourceBuild: async () => ({ buildId: "build-1" }),
    log: (fields, message) => logs.push(JSON.stringify({ ...fields, message })),
  };
}

function call(id: string, params: Record<string, unknown> = {}, auth = fullAccess) {
  setupPullRequestUrl ??= null;
  const deps = {
    enabled: async () => true,
    keysActAsAdmin: async () => keysActAsAdmin,
    setup: {
      status: async () =>
        setupStatus({
          links: [{ ...link, setupPullRequestUrl }],
          agents: agents.map((a) => ({ ...a, language: "python", status: "active" })),
          builds: [],
        }),
      deps: setupDeps,
    },
    trackServerEvent: (async (event: string) => {
      events.push(event);
    }) as never,
  } as unknown as RepositoryOperationDeps;
  return dispatchOperation(
    id,
    { projectId: PROJECT, ...params },
    {
      registry: buildRegistry(repositoryOperations(deps)),
      auth,
      projectOwner: async () => ({ organizationId: "org-1" }),
    },
  );
}

test("the setup tools take a project from paths to done, and setup_completed fires once", async () => {
  setupPullRequestUrl = null;
  const first = (await call("repository_setup_status")) as {
    ok: true;
    data: { step: string; repositories: Array<{ defaultBranch: string }> };
    hint: string;
  };
  assert.equal(first.data.step, "paths");
  assert.equal(first.data.repositories[0]?.defaultBranch, "main");
  // No agent has a path yet: Ratel builds nothing, so the hint promises no build.
  assert.match(
    first.hint,
    /^acme\/support-agent: Ratel finds agents on main, its default branch\./,
  );

  assert.ok((await call("repository_set_sandbox_path", { codeAgentId: IMAGE, path: "image" })).ok);
  assert.ok(
    (await call("repository_set_sandbox_path", { codeAgentId: SIMULATED, path: "simulated" })).ok,
  );
  const key = (await call("repository_provision_ci_key", { repositoryId: 4242 })) as {
    ok: true;
    data: Record<string, unknown>;
  };
  assert.equal(key.ok, true);
  assert.equal(key.data.secretName, "RATEL_API_KEY");
  assert.equal(JSON.stringify(key).includes(issued[0] as string), false);
  assert.equal(await app.openSecret("acme/support-agent", "RATEL_API_KEY"), issued[0]);

  const pr = (await call("repository_open_setup_pr", { repositoryId: 4242 })) as {
    ok: true;
    data: { pullRequest: { url: string }; workflows: Array<{ path: string }> };
  };
  assert.deepEqual(
    pr.data.workflows.map((w) => w.path),
    [".github/workflows/ratel.yml"],
  );
  assert.equal(pr.data.pullRequest.url, "https://github.com/acme/support-agent/pull/1");

  const last = (await call("repository_setup_status")) as {
    ok: true;
    data: { step: string };
    hint: string;
  };
  assert.equal(last.data.step, "done");
  // triage is simulated now: Ratel builds it on a push to main.
  assert.match(last.hint, /^acme\/support-agent builds main, its default branch\./);
  assert.deepEqual(events, [
    "feature.repositories.sandbox_path_set",
    "feature.repositories.sandbox_path_set",
    "feature.repositories.ci_key_provisioned",
    "feature.repositories.setup_pr_opened",
    "feature.repositories.setup_completed",
  ]);
  for (const line of logs) assert.equal(line.includes(issued[0] as string), false);
});

test("a full-access key is refused where the edition has members, since any member can make one", async () => {
  keysActAsAdmin = false;
  try {
    const result = await call("repository_provision_ci_key", { repositoryId: 4242 });
    assert.deepEqual(
      { ok: result.ok, reason: (result as { reason?: string }).reason },
      { ok: false, reason: "not_admin" },
      JSON.stringify(result),
    );
    assert.equal(keys.length, 0);
  } finally {
    keysActAsAdmin = true;
  }
});

test("a key without full access and a person who is not an admin are refused", async () => {
  const scoped = { ...fullAccess, scopes: ["mcp:read", "mcp:write"] } as McpAuthContext;
  const member: McpAuthContext = {
    kind: "oauth",
    externalUserId: "ext",
    userId: "user-1",
    memberships: [
      {
        organizationId: "org-1",
        role: "member",
        organization: { id: "org-1", slug: "acme", effectivePlan: "pro" },
      },
    ],
  };
  for (const auth of [scoped, member]) {
    const result = await call("repository_provision_ci_key", { repositoryId: 4242 }, auth);
    assert.deepEqual(
      { ok: result.ok, reason: (result as { reason?: string }).reason },
      { ok: false, reason: "not_admin" },
      JSON.stringify(result),
    );
  }
  assert.equal(keys.length, 0);
  assert.equal(app.secrets.size, 0);
});

test("repository_set_sandbox_path without a builder refuses simulated with builder_unavailable", async () => {
  builderAvailable = false;
  try {
    const refused = await call("repository_set_sandbox_path", {
      codeAgentId: SIMULATED,
      path: "simulated",
    });
    assert.equal(refused.ok, false);
    assert.equal((refused as { error: string }).error, "unavailable");
    assert.equal((refused as { reason?: string }).reason, "builder_unavailable");
    assert.equal(agents.find((a) => a.id === SIMULATED)?.sandboxPath, null);
  } finally {
    builderAvailable = true;
  }
});

test("another project's CI setup of the repository refuses the key and the setup PR, and says so (A2-1)", async () => {
  heldElsewhere = true;
  try {
    for (const tool of ["repository_provision_ci_key", "repository_open_setup_pr"]) {
      const refused = (await call(tool, { repositoryId: 4242 })) as {
        ok: false;
        error: string;
        reason?: string;
        message: string;
      };
      assert.equal(refused.ok, false);
      assert.equal(refused.error, "conflict");
      assert.equal(refused.reason, "repository_taken");
      assert.match(refused.message, /Another Ratel project already set up CI for this repository/);
    }
    assert.equal(keys.length, 0);
    assert.equal(app.secrets.size, 0);
    assert.equal(app.branchWrites.length, 0);
  } finally {
    heldElsewhere = false;
  }
});
