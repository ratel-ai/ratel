import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import * as platform from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { FakeGitHubApp } from "../github/fake";
import { linkCodeAgents } from "../links/link-agents";
import { codeAgentLinkStore } from "../links/store";
import { createDrizzleCodeAgentStore } from "./adapters/drizzle-store";
import { MONOREPO } from "./fixtures";
import { runDetectJob } from "./job";
import { listCodeAgents, redetectRepository, updateCodeAgent } from "./service";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const ORG = "22222222-2222-4222-8222-222222222222";
const SHA = "a".repeat(40);
const NEXT = "b".repeat(40);
const NOW = new Date("2026-11-30T09:00:00Z");

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;

/** A detection of the fixture monorepo at `sha`, with a model that says `gpt-5.1`, then the linking. */
function detect(sha: string) {
  const app = new FakeGitHubApp().addRepository(77, {
    id: 4242,
    fullName: "acme/agents",
    defaultBranch: "main",
    private: true,
    commits: { [SHA]: MONOREPO, [NEXT]: MONOREPO },
  });
  return runDetectJob(
    PROJECT,
    { repositoryId: 4242, sha },
    {
      app,
      traceKeys: async () => ({ keys: [], links: [] }),
      link: async () => ({
        projectId: PROJECT,
        provider: "github",
        repositoryId: 4242,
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
        linkedAt: NOW,
      }),
      model: {
        model: "fake",
        fingerprint: (input) => JSON.stringify(input),
        extract: async () => ({ name: null, model: "gpt-5.1", prompts: [], tools: [] }),
      },
      store: createDrizzleCodeAgentStore(db),
      linkAgents: (projectId) =>
        linkCodeAgents(projectId, { ...codeAgentLinkStore(db), now: () => NOW }),
      now: () => NOW,
    },
  );
}

const support = async () =>
  (await listCodeAgents(PROJECT, { now: NOW }, db)).agents.find(
    (agent) => agent.folder === "agents/support",
  );

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema: platform }) as unknown as ReturnType<typeof getDb>;
  await client.exec(`
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'Agents', 'agents'), ('${OTHER}', '${ORG}', 'Other', 'other');
    insert into project_repositories (project_id, repository_id, full_name, installation_id, default_branch, linked_by)
      values ('${PROJECT}', 4242, 'acme/agents', 77, 'main', 'user_1');
  `);
  await detect(SHA);
});

after(async () => {
  await client.close();
});

test("lists the code agents with their repository, facts and link", async () => {
  const list = await listCodeAgents(PROJECT, { now: NOW }, db);
  assert.deepEqual(
    list.agents.map((agent) => [agent.repository, agent.folder, agent.framework, agent.model]),
    [
      ["acme/agents", "agents/research", "vercel-ai", "gpt-5.1"],
      ["acme/agents", "agents/support", "openai-agents", "gpt-5.1"],
    ],
  );
  assert.equal((await support())?.link, null);
  assert.deepEqual((await listCodeAgents(OTHER, {}, db)).agents, []);
});

test("a correction writes manual and survives a new detection; a chosen key is a manual link", async () => {
  const agent = await support();
  assert.ok(agent);
  const result = await updateCodeAgent(
    PROJECT,
    agent.id,
    { model: "gpt-5-mini", dockerfilePath: null, agentKey: "support-prod" },
    NOW,
    db,
  );
  assert.deepEqual(result, { changed: ["model", "dockerfilePath", "agentKey"] });

  await detect(NEXT);

  const after = await support();
  assert.equal(after?.model, "gpt-5-mini");
  assert.equal(after?.dockerfilePath, null);
  assert.equal(after?.detectedAtSha, NEXT);
  assert.deepEqual(after?.manualFields.sort(), ["dockerfilePath", "model"]);
  assert.deepEqual(after?.link, {
    agentKey: "support-prod",
    source: "manual",
    confidence: 1,
    reasons: [],
    subAgents: [],
  });
  assert.equal(after?.unlinked, null);
});

test("a correction of another project's agent finds nothing", async () => {
  const agent = await support();
  assert.equal(await updateCodeAgent(OTHER, agent?.id ?? "", { name: "x" }, NOW, db), null);
});

test("a correction of an id that is not a UUID finds nothing, and does not throw", async () => {
  assert.equal(await updateCodeAgent(PROJECT, "not-a-uuid", { name: "x" }, NOW, db), null);
});

test("a key of null drops the link", async () => {
  const agent = await support();
  await updateCodeAgent(PROJECT, agent?.id ?? "", { agentKey: null }, NOW, db);
  assert.equal((await support())?.link, null);
});

test("a new detection is queued only for a repository the project links", async () => {
  const queued: unknown[] = [];
  const deps = {
    linked: async (projectId: string, repositoryId: number) =>
      projectId === PROJECT && repositoryId === 4242,
    enqueue: async (input: unknown) => {
      queued.push(input);
      return { id: "job-1" };
    },
  };
  assert.deepEqual(await redetectRepository(PROJECT, 4242, deps), { jobId: "job-1" });
  assert.equal(await redetectRepository(PROJECT, 1, deps), null);
  assert.deepEqual(queued, [{ projectId: PROJECT, repositoryId: 4242 }]);
});
