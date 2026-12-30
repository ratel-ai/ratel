import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { seedSpans } from "@/lib/platform/clickhouse/seed/test-support";
import { testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as platform from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { changedAgents } from "../before-after/agents";
import { agentFacts } from "../before-after/store";
import { codeAgentIdsFor } from "../events/rows";
import { codeAgentFolders } from "../events/store";
import { FakeGitHubApp } from "../github/fake";
import { TarballTooLargeError } from "../github/port";
import { MAX_TARBALL_BYTES } from "../github/read";
import { linkCodeAgents, traceKeysOf } from "../links/link-agents";
import { codeAgentLinkStore } from "../links/store";
import type { ProjectRepositoryRow } from "../schema";
import { createDrizzleCodeAgentStore } from "./adapters/drizzle-store";
import { PIPELINES, PIPELINES_REPO } from "./fixtures";
import { type DetectJobDeps, runDetectJob } from "./job";
import type { FactsModel } from "./ports";

/**
 * The real flow on one app with five pipelines, shaped like ratel-ai/ratel's `web`: the traces
 * show ten agent keys, the detection finds where the code sets each one, and the linking links
 * each key to the code agent that sets it.
 */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const REPOSITORY_ID = 1095;
const SHA = "7".repeat(40);
const NOW = new Date("2026-12-14T09:00:00Z");

const LINK: ProjectRepositoryRow = {
  projectId: PROJECT,
  provider: "github",
  repositoryId: REPOSITORY_ID,
  fullName: "acme/platform",
  installationId: 77,
  defaultBranch: "main",
  versionBranches: [],
  pullRequests: true,
  configPath: "ratel.yaml",
  ciApiKeyId: null,
  setupPullRequestUrl: null,
  setupWorkflows: [],
  linkedBy: "user_1",
  linkedAt: new Date("2026-12-01T08:00:00Z"),
};

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;
/** The files sent to the model, by the entry point of the agent. */
let sent: Map<string, string[]>;

function app(files: Readonly<Record<string, string>> = PIPELINES_REPO) {
  return new FakeGitHubApp().addRepository(77, {
    id: REPOSITORY_ID,
    fullName: "acme/platform",
    defaultBranch: "main",
    private: true,
    branches: { main: SHA },
    commits: { [SHA]: files },
  });
}

/** A model that records what it is sent and answers nothing more than a real one finds. */
const recordingModel: FactsModel = {
  model: "fake",
  fingerprint: (input) => JSON.stringify(input),
  async extract({ candidate, files }) {
    sent.set(
      candidate.entryPoint,
      files.map((file) => file.path),
    );
    return { name: null, model: null, prompts: [], tools: [] };
  },
};

function deps(overrides: Partial<DetectJobDeps> = {}): DetectJobDeps {
  const links = () => ({ ...codeAgentLinkStore(db), now: () => NOW });
  return {
    app: app(),
    link: async (projectId, repositoryId) =>
      projectId === PROJECT && repositoryId === REPOSITORY_ID ? LINK : null,
    model: recordingModel,
    store: createDrizzleCodeAgentStore(db),
    traceKeys: (projectId) => traceKeysOf(projectId, links()),
    linkAgents: (projectId) => linkCodeAgents(projectId, links()),
    now: () => NOW,
    ...overrides,
  };
}

/** One span of an agent key an hour ago, under `caller`'s turn when given. */
async function span(agentKey: string, caller?: string) {
  const at = new Date(NOW.getTime() - 60 * 60_000);
  await seedSpans([
    {
      id: randomUUID(),
      projectId: PROJECT,
      traceId: randomUUID().replaceAll("-", ""),
      spanId: randomUUID().replaceAll("-", "").slice(0, 16),
      name: "work",
      kind: 1,
      spanClass: "other",
      startedAt: at,
      endedAt: at,
      durationMs: 1,
      statusCode: 0,
      attributes: {},
      agentKey,
      callerAgentKey: caller ?? null,
    },
  ]);
}

/** Empties the spans of the test process's ClickHouse: the traces' keys are gone. */
async function clearSpans() {
  await testProcessClickHouse()!.client.command({ query: "TRUNCATE TABLE spans" });
}

async function linked(): Promise<Record<string, { key: string; source: string; score: number }>> {
  const { rows } = await client.query<{
    code_key: string;
    entry_point: string;
    agent_key: string;
    source: string;
    confidence: number;
  }>(
    `select a.agent_key as code_key, a.entry_point, l.agent_key, l.source, l.confidence
       from code_agent_links l join code_agents a on a.id = l.code_agent_id
      where l.project_id = $1`,
    [PROJECT],
  );
  return Object.fromEntries(
    rows.map((row) => [
      row.code_key || row.entry_point,
      { key: row.agent_key, source: row.source, score: row.confidence },
    ]),
  );
}

const agents = () => createDrizzleCodeAgentStore(db).rows(PROJECT);

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema: platform }) as unknown as ReturnType<typeof getDb>;
  await client.exec(
    `insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Platform', 'platform');`,
  );
});

after(async () => {
  await client.close();
});

beforeEach(async () => {
  sent = new Map();
  await client.exec("delete from code_agents;");
  await clearSpans();
});

describe("an app with five pipelines", () => {
  test("each agent key of the traces becomes a code agent where the code sets it, linked to it", async () => {
    for (const [parent, child] of PIPELINES) {
      await span(parent);
      await span(child, parent);
    }
    const result = await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    assert.equal((result as { linked: number }).linked, 10);
    assert.deepEqual((result as { keySearchError: string | null }).keySearchError, null);

    const rows = await agents();
    // The app folder is its ten keyed agents, not one more agent with no key.
    assert.deepEqual(
      rows.map((row) => [row.agentKey, row.name, row.entryPoint, row.folder, row.status]).sort(),
      [
        ["agent_run", "agent_run", "web/src/lib/agents/threads/store.ts", "web", "detected"],
        [
          "assign_topics",
          "assign_topics",
          "web/src/lib/readings/topics/queries.ts",
          "web",
          "detected",
        ],
        [
          "cluster_intents",
          "cluster_intents",
          "web/src/lib/readings/intent-engine/jobs.ts",
          "web",
          "detected",
        ],
        ["draft_fix", "draft_fix", "web/src/lib/views/fix-drafts/resolve.ts", "web", "detected"],
        [
          "eval_gate_fix_draft",
          "eval_gate_fix_draft",
          "web/src/lib/views/fix-drafts/model.ts",
          "web",
          "detected",
        ],
        [
          "intent_names",
          "intent_names",
          "web/src/lib/readings/intent-engine/names-job.ts",
          "web",
          "detected",
        ],
        [
          "label_workflows",
          "label_workflows",
          "web/src/lib/readings/trace-signals/workflows/label-job.ts",
          "web",
          "detected",
        ],
        ["project_agent", "project_agent", "web/src/lib/agents/runtime/job.ts", "web", "detected"],
        ["topics_names", "topics_names", "web/src/lib/readings/topics/job.ts", "web", "detected"],
        [
          "workflow_label",
          "workflow_label",
          "web/src/lib/readings/trace-signals/workflows/label-job.ts",
          "web",
          "detected",
        ],
      ],
    );

    // Both keys of each pipeline link to the code that sets them, each above the threshold.
    const links = await linked();
    for (const row of rows) {
      assert.deepEqual(
        { key: links[row.agentKey]?.key ?? null, source: links[row.agentKey]?.source },
        { key: row.agentKey, source: "code-key" },
        row.agentKey,
      );
    }
    for (const link of Object.values(links)) assert.ok(link.score >= 0.6);
    // Never one key on two code agents.
    const keys = (
      await client.query<{ agent_key: string }>("select agent_key from code_agent_links")
    ).rows;
    assert.equal(new Set(keys.map((k) => k.agent_key)).size, keys.length);
  });

  test("the model reads the files the entry point imports, not the app's shallow files", async () => {
    await span("agent_run");
    await span("project_agent", "agent_run");
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    const context = sent.get("web/src/lib/agents/runtime/job.ts") ?? [];
    assert.deepEqual(context.slice(0, 5), [
      "web/src/lib/agents/runtime/job.ts",
      "web/package.json",
      "web/Dockerfile",
      "web/src/lib/platform/model-call.ts",
      "web/src/lib/agents/runtime/run.ts",
    ]);
    assert.ok(context.includes("web/src/lib/agents/runtime/model.ts"));
    assert.ok(context.includes("web/src/lib/agents/runtime/prompt.ts"));
  });

  test("with no model, the static rules read the model, the prompt and the tools of the Vercel AI SDK code", async () => {
    await span("agent_run");
    await span("project_agent", "agent_run");
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps({ model: null }));
    const agent = (await agents()).find((row) => row.agentKey === "project_agent");
    assert.deepEqual(
      {
        status: agent?.status,
        model: agent?.model,
        prompts: agent?.prompts,
        tools: agent?.tools.map((tool) => [tool.name, tool.description]),
      },
      {
        status: "static",
        model: "claude-sonnet-5-5",
        prompts: [
          { name: "PROJECT_AGENT_SYSTEM", text: "You are the project agent. Answer with proof." },
        ],
        tools: [["searchTraces", "Search the project's traces."]],
      },
    );
  });

  test("a failed model call is named in the result, and the agent keeps its static facts", async () => {
    await span("draft_fix");
    const failing: FactsModel = {
      ...recordingModel,
      async extract() {
        throw new Error("overloaded");
      },
    };
    const result = await runDetectJob(
      PROJECT,
      { repositoryId: REPOSITORY_ID },
      deps({ model: failing }),
    );
    assert.deepEqual((result as { factsErrors: unknown }).factsErrors, [
      { agent: "web#draft_fix", error: "the model call failed: overloaded" },
    ]);
  });

  test("with no traces yet, the app is one agent found by its folder", async () => {
    const result = await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    assert.deepEqual((result as { found: string[] }).found, ["web"]);
    const [web] = await agents();
    assert.deepEqual(
      [web.agentKey, web.entryPoint, web.framework],
      ["", "web/src/lib/agents/runtime/run.ts", "vercel-ai"],
    );
    // The context follows run.ts's imports past the app's many shallow files.
    assert.ok(
      sent
        .get("web/src/lib/agents/runtime/run.ts")
        ?.includes("web/src/lib/agents/runtime/model.ts"),
    );
  });

  test("once the traces show keys, the folder agent becomes missing and its keyed agents take its place", async () => {
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    await span("cluster_intents");
    await span("intent_names", "cluster_intents");
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    assert.deepEqual((await agents()).map((row) => [row.agentKey, row.status]).sort(), [
      ["", "missing"],
      ["cluster_intents", "detected"],
      ["intent_names", "detected"],
    ]);
  });

  test("an agent found by its key stays when its key leaves the traces' window", async () => {
    await span("draft_fix");
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    await clearSpans();
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    assert.deepEqual(
      (await agents()).map((row) => [row.agentKey, row.status]),
      [["draft_fix", "detected"]],
    );
  });

  test("a key goes to a file of a project with an agent, not to a shared package's constant", async () => {
    await span("draft_fix");
    const files = {
      ...PIPELINES_REPO,
      "packages/shared/package.json": JSON.stringify({ name: "shared" }),
      "packages/shared/src/kinds.ts": 'export const DRAFT_FIX = "draft_fix";\n',
    };
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps({ app: app(files) }));
    assert.deepEqual(
      (await agents()).map((row) => [row.agentKey, row.entryPoint]),
      [["draft_fix", "web/src/lib/views/fix-drafts/resolve.ts"]],
    );
  });

  test("a pull request changes the pipelines whose code it touches, not every agent of the app", async () => {
    for (const [parent, child] of PIPELINES) {
      await span(parent);
      await span(child, parent);
    }
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    const facts = await agentFacts(db)(PROJECT, REPOSITORY_ID);
    const change = changedAgents(
      [
        {
          path: "web/src/lib/readings/topics/job.ts",
          oldPath: "web/src/lib/readings/topics/job.ts",
          status: "modified",
          binary: false,
          added: ["const x = 1;"],
          removed: [],
        },
      ],
      facts,
    );
    assert.deepEqual(change.map((agent) => agent.name).sort(), ["assign_topics", "topics_names"]);
    // A shared helper of the app that no pipeline's folder holds is each pipeline's.
    const shared = changedAgents(
      [
        {
          path: "web/src/lib/platform/model-call.ts",
          oldPath: "web/src/lib/platform/model-call.ts",
          status: "modified",
          binary: false,
          added: ["const y = 2;"],
          removed: [],
        },
      ],
      facts,
    );
    assert.equal(shared.length, 10);
  });

  test("a push of a shared helper tags each keyed agent, not the folder agent they replaced", async () => {
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    await span("cluster_intents");
    await span("intent_names", "cluster_intents");
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    const folders = await codeAgentFolders(PROJECT, REPOSITORY_ID, db);
    const ids = codeAgentIdsFor(["web/src/lib/platform/model-call.ts"], folders);
    const keyed = (await agents()).filter((row) => row.agentKey).map((row) => row.id);
    assert.deepEqual([...ids].sort(), [...keyed].sort());
  });

  test("a tarball past the limit stops the key search, named in the result", async () => {
    await span("draft_fix");
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    const big = app();
    const limits: (number | undefined)[] = [];
    big.downloadTarball = async (_repository, _sha, options) => {
      limits.push(options?.maxBytes);
      throw new TarballTooLargeError(options?.maxBytes ?? 0);
    };
    const result = await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps({ app: big }));
    assert.deepEqual(limits, [MAX_TARBALL_BYTES]);
    assert.equal(
      (result as { keySearchError: string | null }).keySearchError,
      "the code was not searched for agent keys: the repository is too large",
    );
    assert.deepEqual(
      (await agents()).map((row) => [row.agentKey, row.status]),
      [["draft_fix", "detected"]],
    );
  });

  test("a folder agent linked to a key no code sets stays beside the keyed agents", async () => {
    await span("acme-web-main");
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    assert.equal((await linked())["web/src/lib/agents/runtime/run.ts"]?.key, "acme-web-main");
    await span("draft_fix");
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    assert.deepEqual(
      (await agents()).map((row) => [row.agentKey, row.status]),
      [
        ["", "detected"],
        ["draft_fix", "detected"],
      ],
    );
  });

  test("a person who confirms a keyed agent's own key keeps that agent", async () => {
    await span("draft_fix");
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    await client.exec("update code_agent_links set source = 'manual';");
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    assert.deepEqual(
      (await agents()).map((row) => [row.agentKey, row.status]),
      [["draft_fix", "detected"]],
    );
    assert.deepEqual((await linked()).draft_fix?.source, "manual");
  });

  test("a folder agent a person corrected stays beside the keyed agents of its app", async () => {
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    await client.exec(`update code_agents set name = 'Web app', manual = '{"name":"Web app"}';`);
    await span("draft_fix");
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    assert.deepEqual(
      (await agents()).map((row) => [row.agentKey, row.name, row.status]),
      [
        ["", "Web app", "detected"],
        ["draft_fix", "draft_fix", "detected"],
      ],
    );
  });

  test("a failed key search marks nothing missing and brings no folder agent back", async () => {
    await span("draft_fix");
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    const broken = app();
    broken.downloadTarball = () =>
      Promise.reject(Object.assign(new Error("Bad gateway <html>"), { status: 502 }));
    const result = await runDetectJob(
      PROJECT,
      { repositoryId: REPOSITORY_ID },
      deps({ app: broken }),
    );
    assert.equal(
      (result as { keySearchError: string | null }).keySearchError,
      "the code was not searched for agent keys: HTTP 502",
    );
    assert.deepEqual(
      (await agents()).map((row) => [row.agentKey, row.status]),
      [["draft_fix", "detected"]],
    );
  });

  test("a key a person linked by hand is not searched, and the agent it is linked to stays", async () => {
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    const [web] = await agents();
    await client.query(
      `insert into code_agent_links (code_agent_id, project_id, agent_key, source, confidence) values ($1, $2, 'cluster_intents', 'manual', 1)`,
      [web.id, PROJECT],
    );
    await span("cluster_intents");
    await span("intent_names", "cluster_intents");
    await runDetectJob(PROJECT, { repositoryId: REPOSITORY_ID }, deps());
    assert.deepEqual((await agents()).map((row) => [row.agentKey, row.status]).sort(), [
      ["", "detected"],
      ["intent_names", "detected"],
    ]);
    const links = await linked();
    assert.deepEqual(links["web/src/lib/agents/runtime/run.ts"]?.key, "cluster_intents");
    assert.equal(links["web/src/lib/agents/runtime/run.ts"]?.source, "manual");
    assert.equal(links.intent_names?.key, "intent_names");
  });
});
