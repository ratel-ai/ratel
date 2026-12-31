import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import * as platform from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { FakeGitHubApp } from "../github/fake";
import type { GitHubApp } from "../github/port";
import type { ProjectRepositoryRow } from "../schema";
import { createDrizzleCodeAgentStore } from "./adapters/drizzle-store";
import { detectCodeAgents } from "./detect";
import type { AgentFacts } from "./domain/facts";
import { planDetection } from "./domain/merge";
import { MONOREPO } from "./fixtures";
import { type DetectJobDeps, runDetectJob } from "./job";
import type { FactsModel } from "./ports";
import * as schema from "./schema";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const REPOSITORY_ID = 4242;
const FIRST = "a".repeat(40);
const SECOND = "b".repeat(40);
const THIRD = "c".repeat(40);
/** A commit that changes one file of the support agent. */
const FOURTH = "d".repeat(40);
const SUPPORT_ENTRY = "agents/support/support/main.py";

const LINK: ProjectRepositoryRow = {
  projectId: PROJECT,
  provider: "github",
  repositoryId: REPOSITORY_ID,
  fullName: "acme/agents",
  installationId: 77,
  defaultBranch: "main",
  versionBranches: [],
  pullRequests: true,
  configPath: "ratel.yaml",
  ciApiKeyId: null,
  setupPullRequestUrl: null,
  setupWorkflows: [],
  linkedBy: "user_1",
  linkedAt: new Date("2026-11-30T08:00:00Z"),
};

/** The facts the fake model gives, by language: what a real model reads in the fixtures. */
const FACTS: Record<string, AgentFacts> = {
  python: {
    name: "Support",
    model: "gpt-5.1",
    prompts: [
      { name: "SYSTEM", text: "You help customers with their orders. Never refund twice." },
    ],
    tools: [
      {
        name: "refund_order",
        description: "Refund an order once.",
        schema: { type: "object" },
        kind: "tool",
      },
      {
        name: "docs",
        description: null,
        schema: { transport: "streamable-http", url: "https://docs.example.com/mcp" },
        kind: "mcp",
      },
    ],
  },
  typescript: {
    name: null,
    model: "claude-sonnet-5-5",
    prompts: [{ name: "SYSTEM", text: "You are a careful research assistant." }],
    tools: [
      { name: "searchPapers", description: "Search papers by topic.", schema: null, kind: "tool" },
    ],
  },
};

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;
let sent: string[];
/** The folder of each agent the model was called for. */
let calls: string[];
let read: string[];

/** A fake model that records every file it is sent and answers {@link FACTS}. */
function fakeModel(overrides: Partial<Record<string, Partial<AgentFacts>>> = {}): FactsModel {
  return {
    model: "fake",
    // Another answer stands for another model: its input is not the same.
    fingerprint: ({ candidate, files }) => JSON.stringify([candidate, files, overrides]),
    async extract({ candidate, files }) {
      calls.push(candidate.folder);
      sent.push(...files.map((file) => file.path));
      return { ...FACTS[candidate.language], ...overrides[candidate.language] };
    },
  };
}

/** The fake App, with every file read recorded. */
function recordingApp(): GitHubApp {
  const fake = new FakeGitHubApp().addRepository(77, {
    id: REPOSITORY_ID,
    fullName: "acme/agents",
    defaultBranch: "main",
    private: true,
    branches: { main: FIRST },
    commits: {
      [FIRST]: MONOREPO,
      [SECOND]: MONOREPO,
      // The research agent was removed.
      [THIRD]: Object.fromEntries(
        Object.entries(MONOREPO).filter(([path]) => !path.startsWith("agents/research/")),
      ),
      [FOURTH]: { ...MONOREPO, [SUPPORT_ENTRY]: `${MONOREPO[SUPPORT_ENTRY]}\n# changed\n` },
    },
  });
  const readFile = fake.readFile.bind(fake);
  fake.readFile = (repository, sha, path) => {
    read.push(path);
    return readFile(repository, sha, path);
  };
  return fake;
}

function deps(overrides: Partial<DetectJobDeps> = {}): DetectJobDeps {
  return {
    app: recordingApp(),
    link: async (projectId, repositoryId) =>
      projectId === PROJECT && repositoryId === REPOSITORY_ID ? LINK : null,
    model: fakeModel(),
    store: createDrizzleCodeAgentStore(db),
    traceKeys: async () => ({ keys: [], links: [] }),
    now: () => new Date("2026-11-30T09:00:00Z"),
    ...overrides,
  };
}

const rows = () => createDrizzleCodeAgentStore(db).rows(PROJECT);

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema: { ...platform, ...schema } }) as unknown as ReturnType<
    typeof getDb
  >;
  await client.exec(
    `insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agents', 'agents');`,
  );
});

after(async () => {
  await client.close();
});

beforeEach(async () => {
  sent = [];
  calls = [];
  read = [];
  await client.exec("delete from code_agents;");
});

describe("repository_detect", () => {
  test("stores both agents of the fixture with their facts at the head of the default branch", async () => {
    const result = await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    assert.deepEqual(result, {
      sha: FIRST,
      found: ["agents/research", "agents/support"],
      staticOnly: [],
      reused: 0,
      missing: 0,
      skipped: 0,
      keyed: [],
      factsErrors: [],
      keySearchError: null,
    });
    const [research, support] = await rows();
    assert.deepEqual(
      {
        folder: support.folder,
        name: support.name,
        entryPoint: support.entryPoint,
        language: support.language,
        framework: support.framework,
        model: support.model,
        tools: support.tools.map((tool) => [tool.kind, tool.name]),
        prompts: support.prompts.length,
        dockerfilePath: support.dockerfilePath,
        configPath: support.configPath,
        detectedAtSha: support.detectedAtSha,
        status: support.status,
      },
      {
        folder: "agents/support",
        name: "Support",
        entryPoint: "agents/support/support/main.py",
        language: "python",
        framework: "openai-agents",
        model: "gpt-5.1",
        tools: [
          ["tool", "refund_order"],
          ["mcp", "docs"],
        ],
        prompts: 1,
        dockerfilePath: "agents/support/Dockerfile",
        configPath: "agents/support/ratel.yaml",
        detectedAtSha: FIRST,
        status: "detected",
      },
    );
    assert.deepEqual(
      [research.folder, research.name, research.language, research.framework, research.model],
      ["agents/research", "research", "typescript", "vercel-ai", "claude-sonnet-5-5"],
    );
    assert.equal(research.entryPoint, "agents/research/src/agent.ts");
    assert.equal(research.dockerfilePath, "agents/research/Dockerfile");
  });

  test("a field the customer fixed survives the next detection; the rest is updated", async () => {
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: FIRST }, deps());
    await client.exec(
      `update code_agents set model = 'gpt-5-mini', manual = '{"model":"gpt-5-mini"}' where folder = 'agents/support';`,
    );
    await runDetectJob(
      PROJECT,
      { repositoryId: REPOSITORY_ID, sha: SECOND },
      deps({ model: fakeModel({ python: { model: "gpt-5.2", name: "Support v2" } }) }),
    );
    const support = (await rows()).find((row) => row.folder === "agents/support");
    assert.equal(support?.model, "gpt-5-mini");
    assert.deepEqual(support?.manual, { model: "gpt-5-mini" });
    assert.equal(support?.name, "Support v2");
    assert.equal(support?.detectedAtSha, SECOND);
  });

  test("an agent the next commit removed stays, missing, with its fixes", async () => {
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: FIRST }, deps());
    await client.exec(
      `update code_agents set name = 'Researcher', manual = '{"name":"Researcher"}' where folder = 'agents/research';`,
    );
    const result = await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: THIRD }, deps());
    assert.equal((result as { missing: number }).missing, 1);
    const research = (await rows()).find((row) => row.folder === "agents/research");
    assert.equal(research?.status, "missing");
    assert.equal(research?.name, "Researcher");
  });

  test("no .env file is read from GitHub or sent to the model", async () => {
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: FIRST }, deps());
    assert.ok(sent.includes("agents/support/support/main.py"));
    assert.ok(sent.includes("agents/research/src/agent.ts"));
    for (const path of [...sent, ...read]) assert.doesNotMatch(path, /(^|\/)\.env/, path);
  });

  test("with no model the agents keep their static facts", async () => {
    const result = await runDetectJob(
      PROJECT,
      { repositoryId: REPOSITORY_ID, sha: FIRST },
      deps({ model: null }),
    );
    assert.deepEqual((result as { staticOnly: string[] }).staticOnly, [
      "agents/research",
      "agents/support",
    ]);
    const support = (await rows()).find((row) => row.folder === "agents/support");
    assert.equal(support?.status, "static");
    assert.equal(support?.framework, "openai-agents");
    assert.equal(support?.model, null);
  });

  test("the same model input makes no second call and keeps the facts", async () => {
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: FIRST }, deps());
    const before = await rows();
    calls = [];
    const result = await runDetectJob(
      PROJECT,
      { repositoryId: REPOSITORY_ID, sha: SECOND },
      deps(),
    );
    assert.deepEqual(calls, []);
    assert.equal((result as { reused: number }).reused, 2);
    assert.deepEqual((result as { staticOnly: string[] }).staticOnly, []);
    assert.deepEqual(
      await rows(),
      before.map((row) => ({ ...row, detectedAtSha: SECOND })),
    );
  });

  test("a changed file calls the model again for its agent only", async () => {
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: FIRST }, deps());
    calls = [];
    const result = await runDetectJob(
      PROJECT,
      { repositoryId: REPOSITORY_ID, sha: FOURTH },
      deps(),
    );
    assert.deepEqual(calls, ["agents/support"]);
    assert.equal((result as { reused: number }).reused, 1);
  });

  test("reused facts are the model's, not the customer's fixes", async () => {
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: FIRST }, deps());
    await client.exec(
      `update code_agents set model = 'gpt-5-mini', manual = '{"model":"gpt-5-mini"}' where folder = 'agents/support';`,
    );
    calls = [];
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: SECOND }, deps());
    const support = async () => (await rows()).find((row) => row.folder === "agents/support");
    assert.equal((await support())?.model, "gpt-5-mini");
    // Without the fix, the next detection gives the model's own value back.
    await client.exec(`update code_agents set manual = '{}' where folder = 'agents/support';`);
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: SECOND }, deps());
    assert.equal((await support())?.model, "gpt-5.1");
    assert.deepEqual(calls, []);
  });

  test("a missing agent found again takes its stored facts", async () => {
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: FIRST }, deps());
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: THIRD }, deps());
    calls = [];
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: SECOND }, deps());
    assert.deepEqual(calls, []);
    const research = (await rows()).find((row) => row.folder === "agents/research");
    assert.deepEqual([research?.status, research?.model], ["detected", "claude-sonnet-5-5"]);
  });

  test("a failed model call keeps the static facts of that agent, and the next detection calls again", async () => {
    const failing: FactsModel = {
      ...fakeModel(),
      async extract() {
        throw new Error("overloaded");
      },
    };
    await runDetectJob(
      PROJECT,
      { repositoryId: REPOSITORY_ID, sha: FIRST },
      deps({ model: failing }),
    );
    assert.deepEqual(
      (await rows()).map((row) => row.status),
      ["static", "static"],
    );
    const result = await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: FIRST }, deps());
    assert.deepEqual([...calls].sort(), ["agents/research", "agents/support"]);
    assert.equal((result as { reused: number }).reused, 0);
    assert.deepEqual(
      (await rows()).map((row) => row.status),
      ["detected", "detected"],
    );
  });

  test("a failed call for a changed file drops the facts of the call before it", async () => {
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: FIRST }, deps());
    const failing: FactsModel = {
      ...fakeModel(),
      async extract() {
        throw new Error("overloaded");
      },
    };
    await runDetectJob(
      PROJECT,
      { repositoryId: REPOSITORY_ID, sha: FOURTH },
      deps({ model: failing }),
    );
    const support = async () => (await rows()).find((row) => row.folder === "agents/support");
    assert.equal((await support())?.status, "static");
    assert.equal((await support())?.modelFacts, null);
    calls = [];
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: FOURTH }, deps());
    assert.deepEqual(calls, ["agents/support"]);
    assert.equal((await support())?.status, "detected");
  });

  test("links the agents once they are stored, and a failed linking keeps the detection", async () => {
    const linked: string[] = [];
    const result = await runDetectJob(
      PROJECT,
      { repositoryId: REPOSITORY_ID, sha: FIRST },
      deps({
        linkAgents: async (projectId) => {
          linked.push(projectId);
          assert.equal((await rows()).length, 2);
          return { linked: 2 };
        },
      }),
    );
    assert.deepEqual(linked, [PROJECT]);
    assert.equal((result as { linked: number }).linked, 2);
    const failed = await runDetectJob(
      PROJECT,
      { repositoryId: REPOSITORY_ID, sha: SECOND },
      deps({ linkAgents: () => Promise.reject(new Error("db down")) }),
    );
    assert.equal((failed as { sha: string }).sha, SECOND);
  });

  test("detects at most 10 agents, and then marks none missing", async () => {
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: FIRST }, deps());
    const many: Record<string, string> = {};
    for (let i = 0; i < 12; i++) {
      many[`bots/b${String(i).padStart(2, "0")}/requirements.txt`] = "anthropic\n";
      many[`bots/b${String(i).padStart(2, "0")}/main.py`] = "import anthropic\n";
    }
    const snapshot = {
      fullName: "acme/agents",
      sha: SECOND,
      tree: Object.keys(many).map((path) => ({ path, type: "file" as const, size: 20 })),
      truncated: false,
      readFile: async (path: string) => many[path] ?? null,
    };
    const result = await detectCodeAgents(
      { projectId: PROJECT, repositoryId: REPOSITORY_ID, snapshot },
      deps(),
    );
    assert.equal(result.found.length, 10);
    assert.equal(result.skipped, 2);
    assert.equal(result.missing, 0);
    assert.ok((await rows()).every((row) => row.status !== "missing"));
  });

  test("a tree GitHub cut marks no agent missing", async () => {
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: FIRST }, deps());
    const result = await detectCodeAgents(
      {
        projectId: PROJECT,
        repositoryId: REPOSITORY_ID,
        snapshot: {
          fullName: "acme/agents",
          sha: SECOND,
          tree: [],
          truncated: true,
          readFile: async () => null,
        },
      },
      deps(),
    );
    assert.equal(result.missing, 0);
    assert.ok((await rows()).every((row) => row.status === "detected"));
  });

  test("a correction made while a detection runs stays", async () => {
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: FIRST }, deps());
    const store = createDrizzleCodeAgentStore(db);
    // The detection read the agents before the customer saved the correction.
    const plan = planDetection(await store.list(PROJECT, REPOSITORY_ID), [
      {
        folder: "agents/support",
        language: "python",
        status: "detected",
        fields: {
          name: "Support",
          entryPoint: "agents/support/support/main.py",
          framework: "openai-agents",
          model: "gpt-5.2",
          prompts: [],
          tools: [],
          dockerfilePath: "agents/support/Dockerfile",
          configPath: "agents/support/ratel.yaml",
        },
      },
    ]);
    await client.exec(
      `update code_agents set model = 'gpt-5-mini', manual = '{"model":"gpt-5-mini"}' where folder = 'agents/support';`,
    );
    await store.save(
      { projectId: PROJECT, repositoryId: REPOSITORY_ID, sha: SECOND, now: new Date() },
      plan.save,
    );
    const support = (await rows()).find((row) => row.folder === "agents/support");
    assert.equal(support?.model, "gpt-5-mini");
    assert.equal(support?.detectedAtSha, SECOND);
  });

  test("does nothing for a repository the project does not link", async () => {
    assert.deepEqual(await runDetectJob(PROJECT, { repositoryId: 1 }, deps()), {
      skipped: "repository not linked",
    });
    assert.deepEqual(await rows(), []);
  });

  test("refuses a payload with no repository or a sha that is not full", async () => {
    await assert.rejects(runDetectJob(PROJECT, {}, deps()));
    await assert.rejects(
      runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID, sha: "main" }, deps()),
    );
  });
});
