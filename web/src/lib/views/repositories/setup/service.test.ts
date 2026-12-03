import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { beforeEach, describe, test } from "node:test";
import { FakeGitHubApp } from "../github/fake";
import {
  CI_KEY_SCOPES,
  type CodeAgentForSetup,
  openSetupPullRequest,
  provisionCiKey,
  type RepositorySetupDeps,
  SETUP_BRANCH,
  type SetupLink,
  setImageSource,
  setSandboxPath,
  startSourceBuildFor,
} from "./service";
import { WORKFLOW_PATH, workflowFor } from "./templates";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ADMIN = "user_admin";
const MEMBER = "user_member";
const HEAD = "a".repeat(40);
const REPOSITORY_ID = 4242;
const FULL_NAME = "acme/support-agent";

type KeyRow = {
  id: string;
  projectId: string;
  name: string;
  keyHash: string;
  keyPrefix: string;
  scopes: string[];
  revoked: boolean;
};

let app: FakeGitHubApp;
let keys: KeyRow[];
let issued: string[];
let link: SetupLink;
let agents: CodeAgentForSetup[];
let logs: string[];
let queued: string[];
let sourceBuilds: string[];
let setupPullRequestUrl: string | null;
let otherProjectSetup: boolean;
let deps: RepositorySetupDeps;

beforeEach(() => {
  app = new FakeGitHubApp().addRepository(77, {
    id: REPOSITORY_ID,
    fullName: FULL_NAME,
    defaultBranch: "main",
    private: true,
    branches: { main: HEAD },
    commits: { [HEAD]: { "agents/support/main.py": "print('hi')\n" } },
  });
  keys = [];
  issued = [];
  logs = [];
  queued = [];
  sourceBuilds = [];
  setupPullRequestUrl = null;
  otherProjectSetup = false;
  link = {
    projectId: PROJECT,
    repositoryId: REPOSITORY_ID,
    fullName: FULL_NAME,
    installationId: 77,
    defaultBranch: "main",
    configPath: "ratel.yaml",
    ciApiKeyId: null,
    setupWorkflows: [],
    granted: true,
  };
  agents = [
    {
      id: "agent-image",
      repositoryId: REPOSITORY_ID,
      folder: "agents/support",
      name: "support",
      configPath: "agents/support/ratel.yaml",
      dockerfilePath: "agents/support/Dockerfile",
      sandboxPath: null,
      status: "active",
    },
    {
      id: "agent-sim",
      repositoryId: REPOSITORY_ID,
      folder: "agents/triage",
      name: "triage",
      configPath: null,
      dockerfilePath: null,
      sandboxPath: null,
      status: "active",
    },
  ];
  deps = {
    app,
    restricted: async () => false,
    role: async (_projectId, userId) =>
      userId === ADMIN ? "admin" : userId === MEMBER ? "member" : null,
    link: async (projectId, repositoryId) =>
      projectId === link.projectId && repositoryId === link.repositoryId ? { ...link } : null,
    setupHeldElsewhere: async () => otherProjectSetup,
    setCiKey: async (_projectId, _repositoryId, keyId, expected) => {
      if (link.ciApiKeyId !== expected) return false;
      link.ciApiKeyId = keyId;
      return true;
    },
    setSetupPullRequest: async (_projectId, _repositoryId, url, workflows) => {
      setupPullRequestUrl = url;
      link.setupWorkflows = workflows;
    },
    keys: {
      refusal: async () => null,
      generate: () => {
        const plaintext = `rtl_${randomBytes(24).toString("base64url")}`;
        issued.push(plaintext);
        return {
          plaintext,
          hash: createHash("sha256").update(plaintext).digest("hex"),
          prefix: plaintext.slice(0, 8),
        };
      },
      insert: async (row) => {
        const id = `key-${keys.length + 1}`;
        keys.push({ ...row, id, revoked: false });
        return { id };
      },
      revoke: async (projectId, keyId) => {
        const row = keys.find((k) => k.id === keyId && k.projectId === projectId);
        if (row) row.revoked = true;
      },
    },
    codeAgent: async (projectId, id) =>
      projectId === PROJECT ? (agents.find((a) => a.id === id) ?? null) : null,
    codeAgents: async (projectId, repositoryId) =>
      projectId === PROJECT ? agents.filter((a) => a.repositoryId === repositoryId) : [],
    setSandboxPath: async (_projectId, id, path) => {
      const agent = agents.find((a) => a.id === id);
      if (agent) agent.sandboxPath = path;
    },
    builderAvailable: () => true,
    queueSimulatedBuild: async (_projectId, id) => {
      queued.push(id);
    },
    setImageSource: async (_projectId, id, source) => {
      const agent = agents.find((a) => a.id === id);
      if (agent) Object.assign(agent, { sandboxPath: "image", imageSource: source });
    },
    startSourceBuild: async (_projectId, id) => {
      sourceBuilds.push(id);
      return { buildId: `build-${sourceBuilds.length}` };
    },
    log: (fields, message) => {
      logs.push(JSON.stringify({ ...fields, message }));
    },
  };
});

const input = { projectId: PROJECT, repositoryId: REPOSITORY_ID, userId: ADMIN };

describe("provisionCiKey", () => {
  test("sets the secret sealed, stores only the key id, and never logs the key", async () => {
    const result = await provisionCiKey(input, deps);

    assert.equal(result.ok, true);
    assert.equal(issued.length, 1);
    const plaintext = issued[0] as string;
    const sealed = app.secrets.get(FULL_NAME)?.get("RATEL_API_KEY");
    assert.ok(sealed);
    assert.equal(sealed.includes(plaintext), false);
    assert.equal(await app.openSecret(FULL_NAME, "RATEL_API_KEY"), plaintext);

    assert.equal(keys.length, 1);
    assert.equal(keys[0]?.name, `GitHub Actions ${FULL_NAME}`);
    assert.deepEqual(keys[0]?.scopes, [...CI_KEY_SCOPES]);
    assert.equal(link.ciApiKeyId, keys[0]?.id);
    // Neither the stored rows nor the result nor any log line holds the key.
    for (const text of [
      JSON.stringify(keys),
      JSON.stringify(link),
      JSON.stringify(result),
      ...logs,
    ]) {
      assert.equal(text.includes(plaintext), false, text);
    }
  });

  test("a second call rotates: a new key and secret, and the old key is revoked", async () => {
    await provisionCiKey(input, deps);
    const second = await provisionCiKey(input, deps);

    assert.deepEqual(second.ok && second.rotated, true);
    assert.equal(keys.length, 2);
    assert.equal(keys[0]?.revoked, true);
    assert.equal(keys[1]?.revoked, false);
    assert.equal(link.ciApiKeyId, keys[1]?.id);
    assert.equal(await app.openSecret(FULL_NAME, "RATEL_API_KEY"), issued[1]);
  });

  test("a failed secret write revokes the new key and keeps the old one", async () => {
    await provisionCiKey(input, deps);
    app.putRepositorySecret = async () => {
      throw new Error("GitHub put_repository_secret failed (HTTP 502)");
    };

    const result = await provisionCiKey(input, deps);

    assert.deepEqual(result, { ok: false, reason: "github_failed" });
    assert.deepEqual(
      keys.map((k) => k.revoked),
      [false, true],
    );
    assert.equal(link.ciApiKeyId, keys[0]?.id);
  });

  test("a failure to store the key id revokes the new key and keeps the old one", async () => {
    await provisionCiKey(input, deps);
    deps.setCiKey = async () => {
      throw new Error("connection reset");
    };

    await assert.rejects(provisionCiKey(input, deps), /connection reset/);

    assert.deepEqual(
      keys.map((k) => k.revoked),
      [false, true],
    );
    assert.equal(await app.openSecret(FULL_NAME, "RATEL_API_KEY"), issued[0]);
  });

  test("a failed revoke after a refused secret is logged with the key id, and the call still answers", async () => {
    app.putRepositorySecret = async () => {
      throw new Error("GitHub put_repository_secret failed (HTTP 502)");
    };
    deps.keys.revoke = async () => {
      throw new Error("db down");
    };

    const result = await provisionCiKey(input, deps);

    assert.deepEqual(result, { ok: false, reason: "github_failed" });
    assert.ok(logs.some((line) => line.includes('"revoke_failed_api_key_id":"key-1"')));
    assert.equal(link.ciApiKeyId, null);
  });

  test("when the key id cannot go back after a refused secret, the old key is revoked too", async () => {
    await provisionCiKey(input, deps);
    app.putRepositorySecret = async () => {
      throw new Error("GitHub put_repository_secret failed (HTTP 502)");
    };
    const setCiKey = deps.setCiKey;
    deps.setCiKey = async (p, r, keyId, expected) =>
      keyId === "key-1" ? false : setCiKey(p, r, keyId, expected);

    const result = await provisionCiKey(input, deps);

    assert.deepEqual(result, { ok: false, reason: "github_failed" });
    // No live key is left that no column names.
    assert.deepEqual(
      keys.map((k) => k.revoked),
      [true, true],
    );
  });

  test("two setups at once: one wins, the other revokes its own key, and no key is untracked", async () => {
    const [a, b] = await Promise.all([provisionCiKey(input, deps), provisionCiKey(input, deps)]);

    assert.deepEqual([a, b].map((r) => (r.ok ? "ok" : r.reason)).sort(), ["conflict", "ok"]);
    const live = keys.filter((k) => !k.revoked);
    assert.equal(live.length, 1);
    assert.equal(link.ciApiKeyId, live[0]?.id);
    const index = keys.findIndex((k) => k.id === live[0]?.id);
    assert.equal(await app.openSecret(FULL_NAME, "RATEL_API_KEY"), issued[index]);
  });

  test("a refusal of new keys stops before a key or a secret", async () => {
    deps.keys.refusal = async () => "New API keys become available later.";

    const result = await provisionCiKey(input, deps);

    assert.equal(result.ok, false);
    assert.equal(keys.length, 0);
    assert.equal(app.secrets.size, 0);
  });
});

describe("openSetupPullRequest", () => {
  const repository = { installationId: 77, fullName: FULL_NAME };
  const image = (id: string) => {
    const agent = agents.find((a) => a.id === id) as CodeAgentForSetup;
    agent.sandboxPath = "image";
  };

  test("opens one pull request from ratel/setup with one file, based on the default branch", async () => {
    image("agent-image");
    const result = await openSetupPullRequest(input, deps);

    assert.equal(result.ok, true);
    const [write] = app.branchWrites;
    assert.equal(app.branchWrites.length, 1);
    assert.equal(write?.branch, SETUP_BRANCH);
    assert.equal(write?.baseSha, HEAD);
    assert.deepEqual(Object.keys(write?.files ?? {}), [WORKFLOW_PATH]);
    assert.equal(write?.files[WORKFLOW_PATH], workflowFor("agents/support/ratel.yaml"));
    const pulls = app.pullRequests.get(FULL_NAME) ?? [];
    assert.equal(pulls.length, 1);
    assert.equal(pulls[0]?.base, "main");
    assert.equal(pulls[0]?.head, SETUP_BRANCH);
    assert.equal(setupPullRequestUrl, pulls[0]?.url);
    assert.deepEqual(link.setupWorkflows, [{ codeAgentId: "agent-image", path: WORKFLOW_PATH }]);
    // The default branch did not move.
    assert.equal(await app.branchHead(repository, "main"), HEAD);
  });

  test("the workflow runs its default-branch jobs on the repository's default branch", async () => {
    image("agent-image");
    app = new FakeGitHubApp().addRepository(77, {
      id: REPOSITORY_ID,
      fullName: FULL_NAME,
      defaultBranch: "master",
      private: true,
      branches: { master: HEAD },
      commits: { [HEAD]: {} },
    });
    deps.app = app;
    link.defaultBranch = "master";

    await openSetupPullRequest(input, deps);

    assert.match(app.branchWrites[0]?.files[WORKFLOW_PATH] ?? "", /^ {4}branches: \[master\]$/m);
    assert.equal(app.pullRequests.get(FULL_NAME)?.[0]?.base, "master");
  });

  test("a monorepo with two image agents gets one workflow per agent; the old ratel.yml goes", async () => {
    image("agent-image");
    await openSetupPullRequest(input, deps);
    image("agent-sim");

    const second = await openSetupPullRequest(input, deps);

    assert.ok(second.ok);
    const write = app.branchWrites.at(-1);
    assert.deepEqual(write?.files, {
      ".github/workflows/ratel-agents-support.yml": workflowFor(
        "agents/support/ratel.yaml",
        "main",
        "agents/support",
      ),
      ".github/workflows/ratel-agents-triage.yml": workflowFor(
        "agents/triage/ratel.yaml",
        "main",
        "agents/triage",
      ),
      [WORKFLOW_PATH]: null,
    });
    assert.deepEqual(
      link.setupWorkflows.map((w) => w.codeAgentId),
      ["agent-image", "agent-sim"],
    );
    assert.equal(app.pullRequests.get(FULL_NAME)?.length, 1);
  });

  test("in a monorepo each workflow names its agent; a path GitHub would read as code is refused", async () => {
    image("agent-image");
    image("agent-sim");
    await openSetupPullRequest(input, deps);
    const files = app.branchWrites.at(-1)?.files ?? {};
    assert.match(
      files[".github/workflows/ratel-agents-support.yml"] ?? "",
      /^name: "Ratel \(agents\/support\)"$/m,
    );
    assert.match(
      files[".github/workflows/ratel-agents-triage.yml"] ?? "",
      /^name: "Ratel \(agents\/triage\)"$/m,
    );

    (agents[1] as CodeAgentForSetup).configPath = "agents/${{ github.token }}/ratel.yaml";
    const refused = await openSetupPullRequest(input, deps);
    assert.deepEqual(refused, { ok: false, reason: "bad_request" });
    assert.equal(app.branchWrites.length, 1);
  });

  test("with the pull request open, the update goes on top of its branch: a person's commit stays", async () => {
    image("agent-image");
    const first = await openSetupPullRequest(input, deps);
    const head = await app.branchHead(repository, SETUP_BRANCH);
    const theirs = await app.writeBranch(repository, {
      branch: SETUP_BRANCH,
      baseSha: head,
      force: false,
      message: "their Dockerfile",
      files: { "agents/support/Dockerfile": "FROM python:3.13\n" },
    });

    const second = await openSetupPullRequest(input, deps);

    assert.ok(first.ok && second.ok);
    assert.equal(second.reused, true);
    assert.deepEqual(second.pullRequest, first.pullRequest);
    const write = app.branchWrites.at(-1);
    assert.equal(write?.baseSha, theirs.sha);
    assert.equal(write?.force, false);
    const now = await app.branchHead(repository, SETUP_BRANCH);
    assert.equal(
      await app.readFile(repository, now, "agents/support/Dockerfile"),
      "FROM python:3.13\n",
    );
  });

  test("an agent with no ratel.yaml yet gets <folder>/ratel.yaml", async () => {
    image("agent-sim");
    await openSetupPullRequest(input, deps);
    assert.equal(
      app.branchWrites[0]?.files[WORKFLOW_PATH],
      workflowFor("agents/triage/ratel.yaml"),
    );
  });
});

describe("setSandboxPath", () => {
  test("stores image, and queues no build", async () => {
    const result = await setSandboxPath(
      { projectId: PROJECT, codeAgentId: "agent-image", path: "image", userId: ADMIN },
      deps,
    );
    assert.deepEqual(result, { ok: true, path: "image", buildQueued: false });
    assert.equal(agents[0]?.sandboxPath, "image");
    assert.deepEqual(queued, []);
  });

  test("stores simulated and queues the build", async () => {
    const result = await setSandboxPath(
      { projectId: PROJECT, codeAgentId: "agent-sim", path: "simulated", userId: ADMIN },
      deps,
    );
    assert.deepEqual(result, { ok: true, path: "simulated", buildQueued: true });
    assert.deepEqual(queued, ["agent-sim"]);
  });

  test("without a builder refuses simulated with builder_unavailable: no path, no build", async () => {
    deps.builderAvailable = () => false;
    const before = agents.find((a) => a.id === "agent-sim")?.sandboxPath;
    const result = await setSandboxPath(
      { projectId: PROJECT, codeAgentId: "agent-sim", path: "simulated", userId: ADMIN },
      deps,
    );
    assert.deepEqual(result, { ok: false, reason: "builder_unavailable" });
    assert.equal(agents.find((a) => a.id === "agent-sim")?.sandboxPath, before);
    assert.deepEqual(queued, []);
    const image = await setSandboxPath(
      { projectId: PROJECT, codeAgentId: "agent-sim", path: "image", userId: ADMIN },
      deps,
    );
    assert.deepEqual(image, { ok: true, path: "image", buildQueued: false });
  });

  test("refuses a path that is not image or simulated", async () => {
    const result = await setSandboxPath(
      // @ts-expect-error: the wrong path is the test
      { projectId: PROJECT, codeAgentId: "agent-sim", path: "docker", userId: ADMIN },
      deps,
    );
    assert.deepEqual(result, { ok: false, reason: "bad_request" });
  });
});

describe("the grant, checked again before each GitHub write (A1-1)", () => {
  test("a repository that is no longer in a push grant gets no secret, no key and no branch", async () => {
    link.granted = false;
    agents[0] = { ...(agents[0] as CodeAgentForSetup), sandboxPath: "image" };

    assert.deepEqual(await provisionCiKey(input, deps), { ok: false, reason: "not_granted" });
    assert.deepEqual(await openSetupPullRequest(input, deps), { ok: false, reason: "not_granted" });

    assert.equal(keys.length, 0);
    assert.equal(app.secrets.size, 0);
    assert.equal(app.branchWrites.length, 0);
    assert.equal(app.pullRequests.size, 0);
  });
});

describe("one CI setup per repository (A2-1)", () => {
  test("another project's setup of the repository refuses the key and the pull request, with no write", async () => {
    otherProjectSetup = true;
    agents[0] = { ...(agents[0] as CodeAgentForSetup), sandboxPath: "image" };

    const key = await provisionCiKey(input, deps);
    const pull = await openSetupPullRequest(input, deps);

    assert.deepEqual(key, { ok: false, reason: "repository_taken" });
    assert.deepEqual(pull, { ok: false, reason: "repository_taken" });
    assert.equal(keys.length, 0);
    assert.equal(app.secrets.size, 0);
    assert.equal(app.branchWrites.length, 0);
    assert.equal(app.pullRequests.size, 0);
  });
});

describe("the project admin role", () => {
  const calls = {
    provisionCiKey: (userId: string) => provisionCiKey({ ...input, userId }, deps),
    openSetupPullRequest: (userId: string) => openSetupPullRequest({ ...input, userId }, deps),
    setSandboxPath: (userId: string) =>
      setSandboxPath(
        { projectId: PROJECT, codeAgentId: "agent-sim", path: "simulated", userId },
        deps,
      ),
  };

  for (const [name, call] of Object.entries(calls)) {
    test(`${name} refuses a member, a stranger and a support session, and writes nothing`, async () => {
      assert.deepEqual(await call(MEMBER), { ok: false, reason: "not_admin" });
      assert.deepEqual(await call("user_stranger"), { ok: false, reason: "not_found" });
      deps.restricted = async () => true;
      assert.deepEqual(await call(ADMIN), { ok: false, reason: "restricted" });

      assert.equal(keys.length, 0);
      assert.equal(app.secrets.size, 0);
      assert.equal(app.branchWrites.length, 0);
      assert.equal(app.pullRequests.size, 0);
      assert.equal(
        agents.every((a) => a.sandboxPath === null),
        true,
      );
      assert.deepEqual(queued, []);
    });
  }
});

describe("setImageSource", () => {
  const ratel = { projectId: PROJECT, codeAgentId: "agent-image", userId: ADMIN };

  test("Build on Ratel stores the source, sets no secret, opens no pull request and starts the first build", async () => {
    const result = await setImageSource({ ...ratel, source: "ratel_build" }, deps);

    assert.deepEqual(result, { ok: true, source: "ratel_build", buildId: "build-1" });
    const agent = agents.find((a) => a.id === "agent-image");
    assert.equal(agent?.sandboxPath, "image");
    assert.equal(agent?.imageSource, "ratel_build");
    assert.deepEqual(sourceBuilds, ["agent-image"]);
    assert.equal(issued.length, 0, "no CI key");
    assert.equal(app.secrets.size, 0, "no repository secret");
    assert.equal(app.branchWrites.length, 0, "no workflow branch");
  });

  test("Build in your CI stores ci and starts no build", async () => {
    const result = await setImageSource({ ...ratel, source: "ci" }, deps);
    assert.deepEqual(result, { ok: true, source: "ci", buildId: null });
    assert.deepEqual(sourceBuilds, []);
  });

  test("Build on Ratel needs a Dockerfile and an admin", async () => {
    const noDockerfile = await setImageSource(
      { ...ratel, codeAgentId: "agent-sim", source: "ratel_build" },
      deps,
    );
    assert.equal(noDockerfile.ok, false);
    const member = await setImageSource({ ...ratel, userId: MEMBER, source: "ratel_build" }, deps);
    assert.deepEqual(member, { ok: false, reason: "not_admin" });
    assert.deepEqual(sourceBuilds, []);
  });

  test("the setup pull request leaves out the workflow of a Build on Ratel agent", async () => {
    await setImageSource({ ...ratel, source: "ratel_build" }, deps);
    const result = await openSetupPullRequest(input, deps);
    assert.ok(result.ok);
    assert.equal(
      result.workflows.some((w) => w.codeAgentId === "agent-image"),
      false,
    );
  });

  test("startSourceBuildFor builds a Build on Ratel agent and refuses another", async () => {
    assert.equal((await startSourceBuildFor(ratel, deps)).ok, false);
    await setImageSource({ ...ratel, source: "ratel_build" }, deps);
    const started = await startSourceBuildFor(ratel, deps);
    assert.deepEqual(started, { ok: true, buildId: "build-2" });
  });
});
