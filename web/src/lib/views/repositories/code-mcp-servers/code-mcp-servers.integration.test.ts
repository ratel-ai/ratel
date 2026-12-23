import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { seedSpans } from "@/lib/platform/clickhouse/seed/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as platform from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { createDrizzleCodeAgentStore } from "../code-agents/adapters/drizzle-store";
import { type DetectJobDeps, runDetectJob } from "../code-agents/job";
import { FakeGitHubApp } from "../github/fake";
import type { ProjectRepositoryRow } from "../schema";
import { detectMcpServers } from "./detect";
import { REGISTRY_REPO, TS_SDK_REPO } from "./fixtures";
import { linkMcpServers } from "./link";
import { listCodeMcpServers, setMcpServerLink } from "./service";
import { codeMcpServerLinkStore, codeMcpServerStore } from "./store";

/**
 * The MCP servers of the code from the detection job to the reads and the corrections: two
 * projects link the same repository, whose `web` folder holds an agent and an MCP server.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = randomUUID();
const OTHER = randomUUID();
const REPOSITORY_ID = 4242;
const NOW = new Date("2026-11-30T09:00:00Z");
const [FIRST, MOVED, REMOVED] = ["a", "b", "c"].map((char) => char.repeat(40));

/** An agent beside the server, and more sources than the agent scan reads. */
const REPO: Record<string, string> = {
  ...REGISTRY_REPO,
  "web/src/agent.ts": `import { generateText } from "ai";
export const answer = (prompt: string) => generateText({ model: "gpt-5.1", system: "Answer.", prompt });
`,
  ...Object.fromEntries(
    Array.from({ length: 450 }, (_, i) => [`web/src/ui/part-${i}.ts`, `export const P = ${i};\n`]),
  ),
};
const MOVED_REPO = Object.fromEntries(
  Object.entries(REPO).map(([path, text]) => [
    path.replace("web/src/mcp/server.ts", "web/src/mcp/http/server.ts"),
    text,
  ]),
);
const REMOVED_REPO = Object.fromEntries(
  Object.entries(REPO).filter(([path]) => path !== "web/src/mcp/server.ts"),
);

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;
let downloads: number;

function linkOf(projectId: string): ProjectRepositoryRow {
  return {
    projectId,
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
    linkedAt: NOW,
  };
}

function app(): FakeGitHubApp {
  const fake = new FakeGitHubApp().addRepository(77, {
    id: REPOSITORY_ID,
    fullName: "acme/platform",
    defaultBranch: "main",
    private: true,
    branches: { main: FIRST },
    commits: { [FIRST]: REPO, [MOVED]: MOVED_REPO, [REMOVED]: REMOVED_REPO },
  });
  const download = fake.downloadTarball.bind(fake);
  fake.downloadTarball = (...args) => {
    downloads++;
    return download(...args);
  };
  return fake;
}

const link = (projectId: string) =>
  linkMcpServers(projectId, { ...codeMcpServerLinkStore(db), now: () => NOW });

/** Runs the detection job as `register.ts` does; `on` is the `codeMcpServers` switch. */
function detect(projectId: string, sha: string, on = true, agentKeys: string[] = []) {
  const deps: DetectJobDeps = {
    app: app(),
    link: async () => linkOf(projectId),
    model: null,
    store: createDrizzleCodeAgentStore(db),
    traceKeys: async () => ({
      keys: agentKeys.map((agentKey) => ({ agentKey, callers: [] })),
      links: [],
    }),
    now: () => NOW,
    mcpServers: on
      ? async (input) => {
          const result = await detectMcpServers(input, {
            store: codeMcpServerStore(db),
            now: () => NOW,
          });
          await link(input.projectId);
          return result;
        }
      : undefined,
  };
  return runDetectJob(projectId, { repositoryId: REPOSITORY_ID, sha }, deps);
}

const list = (projectId = PROJECT) => listCodeMcpServers(projectId, { now: NOW }, db);
const only = async (projectId = PROJECT) => {
  const { servers } = await list(projectId);
  assert.equal(servers.length, 1);
  return servers[0];
};
const choose = (serverId: string, choice: Parameters<typeof setMcpServerLink>[2]) =>
  setMcpServerLink(PROJECT, serverId, choice, NOW, db);

/** One tool call of an MCP server, an hour before {@link NOW}. */
function call(
  projectId: string,
  mcpServer: string,
  tool: string,
  mcpRole: "provided" | "consumed" = "provided",
) {
  const at = new Date(NOW.getTime() - 60 * 60_000);
  return {
    id: randomUUID(),
    projectId,
    traceId: randomUUID().replaceAll("-", ""),
    spanId: randomUUID().replaceAll("-", "").slice(0, 16),
    name: `tools/call ${tool}`,
    kind: mcpRole === "provided" ? 2 : 3,
    spanClass: "tool_call",
    startedAt: at,
    endedAt: at,
    durationMs: 1,
    statusCode: 0,
    attributes: { "gen_ai.tool.name": tool },
    mcpServer,
    mcpRole,
  };
}

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema: platform }) as unknown as ReturnType<typeof getDb>;
  await client.exec(`
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'One', 'one'), ('${OTHER}', '${ORG}', 'Two', 'two');
    insert into project_repositories (project_id, repository_id, full_name, default_branch, linked_by)
      values ('${PROJECT}', ${REPOSITORY_ID}, 'acme/platform', 'main', 'user_1'),
             ('${OTHER}', ${REPOSITORY_ID}, 'acme/platform', 'main', 'user_1');`);
  await seedSpans([
    // The deployment's service name is neither the name in the code nor the package's.
    ...["whoami", "list_traces", "get_trace", "edition_only"].map((tool) =>
      call(PROJECT, "acme-prod", tool),
    ),
    // A server that answers other tools, and one that an agent of the project only calls.
    call(PROJECT, "billing", "charge"),
    call(PROJECT, "billing", "refund"),
    ...["whoami", "list_traces", "get_trace"].map((tool) =>
      call(PROJECT, "github", tool, "consumed"),
    ),
    call(OTHER, "secret-of-other", "charge"),
  ]);
});

after(async () => {
  await client.close();
});

beforeEach(async () => {
  downloads = 0;
  await client.exec("delete from code_mcp_servers; delete from code_agents;");
});

describe("the MCP servers of the code", () => {
  test("the job finds the server beside the agent and links it by its tools, with the reasons", async () => {
    const result = await detect(PROJECT, FIRST);
    assert.deepEqual((result as { mcpServers: unknown }).mcpServers, {
      found: ["web/src/mcp/server.ts"],
      missing: 0,
      error: null,
    });
    const { servers, serverKeys } = await list();
    assert.deepEqual(serverKeys, ["acme-prod", "billing"], "only servers that report their calls");
    const [server] = servers;
    assert.deepEqual(
      {
        repository: server.repository,
        folder: server.folder,
        language: server.language,
        entryPoint: server.entryPoint,
        name: server.name,
        codeName: server.codeName,
        framework: server.framework,
        tools: server.tools,
        moreTools: server.moreTools,
        dockerfilePath: server.dockerfilePath,
        detectedAtSha: server.detectedAtSha,
        status: server.status,
      },
      {
        repository: "acme/platform",
        folder: "web",
        language: "typescript",
        entryPoint: "web/src/mcp/server.ts",
        name: "platform",
        codeName: null,
        framework: "mcp-sdk",
        tools: ["whoami"],
        moreTools: true,
        dockerfilePath: "web/Dockerfile",
        detectedAtSha: FIRST,
        status: "detected",
      },
    );
    assert.equal(server.link, null, "3 of 4 tools, and no name that matches, is weak evidence");
    assert.match(server.unlinked?.text ?? "", /acme-prod.*names 3 of the 4 tools in the traces/);

    // The code gains the fourth tool: now the evidence is enough.
    await client.exec(
      "update code_mcp_servers set possible_tools = possible_tools || '{edition_only}'",
    );
    await link(PROJECT);
    const linked = await only();
    assert.equal(linked.link?.serverKey, "acme-prod");
    assert.equal(linked.link?.source, "tools");
    assert.deepEqual(
      linked.link?.reasons.map((reason) => reason.text),
      ["its code names 4 of the 4 tools in the traces"],
    );
    assert.equal(linked.unlinked, null);
  });

  test("the switch changes no agent, also past the 400 files of the agent scan, and costs one download", async () => {
    const agents = async () =>
      (await createDrizzleCodeAgentStore(db).rows(PROJECT)).map(({ id: _id, ...row }) => row);
    const off = await detect(PROJECT, FIRST, false, ["answer"]);
    const before = await agents();
    assert.equal(before.length, 1);
    assert.equal(before[0].entryPoint, "web/src/agent.ts");
    assert.equal("mcpServers" in off, false);
    assert.deepEqual((await list()).servers, []);
    await client.exec("delete from code_agents;");
    downloads = 0;
    const { mcpServers, ...on } = (await detect(PROJECT, FIRST, true, ["answer"])) as Record<
      string,
      unknown
    >;
    assert.ok(mcpServers);
    assert.deepEqual(on, off);
    assert.deepEqual(await agents(), before);
    assert.equal(downloads, 1);
  });

  test("a person's link survives a new scoring, a new detection and a move of the file", async () => {
    await detect(PROJECT, FIRST);
    const { id } = await only();
    assert.deepEqual(await choose(id, { link: "manual", serverKey: "billing" }), { ok: true });
    await detect(PROJECT, MOVED);
    const moved = await only();
    assert.equal(moved.id, id);
    assert.equal(moved.entryPoint, "web/src/mcp/http/server.ts");
    assert.deepEqual(moved.link, {
      serverKey: "billing",
      source: "manual",
      confidence: 1,
      reasons: [],
    });
    // `none` stays too, and `auto` gives the decision back to the scoring.
    await choose(id, { link: "none" });
    await detect(PROJECT, FIRST);
    assert.deepEqual(
      [(await only()).link?.serverKey, (await only()).link?.source],
      [null, "manual"],
    );
    await choose(id, { link: "auto" });
    assert.equal((await only()).link, null);
    assert.equal((await only()).unlinked?.kind, "weak");
  });

  test("a scoring that waited uses the servers of its turn, not the ones it saw before", async () => {
    await detect(PROJECT, FIRST);
    await client.exec(
      "update code_mcp_servers set tools = '{whoami,list_traces,get_trace,edition_only}'",
    );
    const store = codeMcpServerLinkStore(db);
    await linkMcpServers(PROJECT, {
      ...store,
      now: () => NOW,
      async serverKeys(projectId, since) {
        const keys = await store.serverKeys(projectId, since);
        // A detection ends while this scoring reads the traces: the tools are gone from the code.
        await client.exec("update code_mcp_servers set tools = '{other}', possible_tools = '{}'");
        return keys;
      },
    });
    assert.equal((await only()).link, null);
  });

  test("a quiet server keeps its automatic link, also when a person lets Ratel decide", async () => {
    await detect(PROJECT, FIRST);
    const { id } = await only();
    await client.exec(`insert into code_mcp_server_links (server_id, project_id, server_key, source, confidence)
      values ('${id}', '${PROJECT}', 'quiet', 'tools', 0.9)`);
    await choose(id, { link: "auto" });
    assert.equal((await only()).link?.serverKey, "quiet");
  });

  test("a server that the next commit removed stays, missing", async () => {
    await detect(PROJECT, FIRST);
    await detect(PROJECT, REMOVED);
    assert.equal((await only()).status, "missing");
  });

  test("a key has one server: a manual link takes an automatic one, and never another manual one", async () => {
    await detect(PROJECT, FIRST);
    const { id: first } = await only();
    // A second server, in a repository of its own.
    await client.exec(`
      insert into project_repositories (project_id, repository_id, full_name, default_branch, linked_by)
        values ('${PROJECT}', 7, 'acme/docs', 'main', 'user_1') on conflict do nothing;
      insert into code_mcp_servers (project_id, repository_id, folder, language, entry_point, name,
        framework, tools, status, detected_at_sha) values ('${PROJECT}', 7, '', 'python', 'main.py',
        'billing', 'fastmcp', '{charge,refund}', 'detected', '${FIRST}');`);
    await link(PROJECT);
    const second = (await list()).servers.find((server) => server.id !== first);
    assert.ok(second);
    assert.equal(second.link?.serverKey, "billing");
    assert.deepEqual(await choose(first, { link: "manual", serverKey: "billing" }), { ok: true });
    const after = (await list()).servers;
    assert.equal(after.find((server) => server.id === first)?.link?.serverKey, "billing");
    assert.equal(after.find((server) => server.id === second.id)?.link, null);
    assert.deepEqual(await choose(second.id, { link: "manual", serverKey: "billing" }), {
      ok: false,
      reason: "key_taken",
      by: "platform",
    });
    assert.deepEqual(await choose(first, { link: "manual", serverKey: "github" }), {
      ok: false,
      reason: "unknown_key",
    });
  });

  test("a project never reads, links or changes a server of another project", async () => {
    await detect(PROJECT, FIRST);
    await detect(OTHER, FIRST);
    const mine = await only(PROJECT);
    const theirs = await only(OTHER);
    assert.notEqual(mine.id, theirs.id);
    assert.deepEqual((await list(OTHER)).serverKeys, ["secret-of-other"]);
    assert.doesNotMatch(JSON.stringify(await list(PROJECT)), /secret-of-other/);
    assert.deepEqual(await choose(theirs.id, { link: "none" }), { ok: false, reason: "not_found" });
    assert.deepEqual(await choose(mine.id, { link: "manual", serverKey: "secret-of-other" }), {
      ok: false,
      reason: "unknown_key",
    });
    assert.equal((await only(OTHER)).link, null);
    await detect(PROJECT, REMOVED);
    assert.equal((await only(OTHER)).status, "detected");
  });

  test("a failed download stores nothing, says why and leaves the agents", async () => {
    const result = await detectMcpServers(
      {
        projectId: PROJECT,
        repositoryId: REPOSITORY_ID,
        snapshot: {
          fullName: "acme/platform",
          sha: FIRST,
          tree: Object.keys(TS_SDK_REPO).map((path) => ({ path, type: "file" as const, size: 1 })),
          truncated: false,
          readFile: async () => null,
          readFiles: () => Promise.reject(new Error("TarballTooLarge")),
        },
      },
      { store: codeMcpServerStore(db), now: () => NOW },
    );
    assert.deepEqual(result, {
      found: [],
      missing: 0,
      error: "the code was not searched for MCP servers: the repository is too large",
    });
  });
});
