import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import * as platform from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { createDrizzleCodeAgentStore } from "../code-agents/adapters/drizzle-store";
import type { CodeAgentFields } from "../code-agents/domain/merge";
import { linkCodeAgents, linkUnlinkedAgents } from "./link-agents";
import { codeAgentLinkStore } from "./store";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-11-30T09:00:00Z");

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;

const fields = (over: Partial<CodeAgentFields>): CodeAgentFields => ({
  name: "agent",
  entryPoint: "main.py",
  framework: "openai-agents",
  model: null,
  prompts: [],
  tools: [],
  dockerfilePath: null,
  configPath: null,
  ...over,
});

const tool = (name: string) => ({ name, description: null, schema: null, kind: "tool" as const });

/** One span of an agent key, an hour before {@link NOW}. */
async function span(agentKey: string, attributes: Record<string, string> = {}, model?: string) {
  await client.query(
    `insert into otel_spans (id, project_id, trace_id, span_id, name, kind, span_class, started_at, ended_at, duration_ms, status_code, model, attributes, agent_key)
     values ($1, $2, $3, $4, 'work', 1, 'other', $5, $5, 1, 0, $6, $7, $8)`,
    [
      randomUUID(),
      PROJECT,
      randomUUID().replaceAll("-", ""),
      randomUUID().replaceAll("-", "").slice(0, 16),
      new Date(NOW.getTime() - 60 * 60_000),
      model ?? null,
      JSON.stringify(attributes),
      agentKey,
    ],
  );
}

const store = () => codeAgentLinkStore(db);
const link = (projectId: string) => linkCodeAgents(projectId, { ...store(), now: () => NOW });
const drain = () =>
  linkUnlinkedAgents({
    projectsWithUnlinked: () => store().projectsWithUnlinked(),
    enabled: async () => true,
    link,
  });

async function links() {
  const { rows } = await client.query<{ folder: string; agent_key: string; source: string }>(
    `select a.folder, l.agent_key, l.source from code_agent_links l join code_agents a on a.id = l.code_agent_id order by a.folder`,
  );
  return rows.map((row) => [row.folder, row.agent_key, row.source]);
}

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema: platform }) as unknown as ReturnType<typeof getDb>;
  await client.exec(
    `insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agents', 'agents');`,
  );
  await createDrizzleCodeAgentStore(db).save(
    { projectId: PROJECT, repositoryId: 4242, sha: "a".repeat(40), now: NOW },
    [
      {
        folder: "agents/support",
        language: "python",
        status: "detected",
        manual: {},
        fields: fields({
          name: "Support",
          model: "gpt-5.1",
          tools: [tool("refund_order"), tool("lookup_order")],
        }),
      },
      {
        folder: "agents/research",
        language: "typescript",
        status: "detected",
        manual: {},
        fields: fields({ name: "research", tools: [tool("searchPapers"), tool("readPaper")] }),
      },
    ],
  );
});

after(async () => {
  await client.close();
});

test("an agent key that appears after the detection gets linked by the drain step", async () => {
  // No span yet: nothing to link, and both agents wait.
  assert.deepEqual(await drain(), { projects: 1, linked: 0 });
  assert.deepEqual(await links(), []);

  await span("support-agent", {}, "gpt-5.1-2025-11-13");
  await span("support-agent", { "gen_ai.tool.name": "refund_order" });
  // A key named nothing like the code, with the research agent's tools.
  await span("papers", { "gen_ai.tool.name": "searchPapers" });
  await span("papers", { "gen_ai.tool.name": "readPaper" });

  assert.deepEqual(await drain(), { projects: 1, linked: 2 });
  assert.deepEqual(await links(), [
    ["agents/research", "papers", "tools"],
    ["agents/support", "support-agent", "name"],
  ]);
  // Every agent has a link: the next run has no project to link.
  assert.deepEqual(await store().projectsWithUnlinked(), []);
});

test("a manual link stays after a new scoring run, and its key goes to no other agent", async () => {
  await client.query(
    `update code_agent_links set agent_key = 'papers', source = 'manual', confidence = 1
     where code_agent_id = (select id from code_agents where folder = 'agents/support')`,
  );
  await client.query(
    `delete from code_agent_links where code_agent_id = (select id from code_agents where folder = 'agents/research')`,
  );
  await link(PROJECT);
  assert.deepEqual(await links(), [["agents/support", "papers", "manual"]]);
});

test("a key the scoring gives to another agent leaves the old one: one agent per key", async () => {
  await client.query("delete from code_agent_links");
  const ids = await client.query<{ id: string; folder: string }>(
    "select id, folder from code_agents order by folder",
  );
  const [research, support] = ids.rows;
  const save = store().save;
  await save(
    PROJECT,
    [{ codeAgentId: research.id, agentKey: "papers", score: 0.6, source: "tools" }],
    NOW,
  );
  await save(
    PROJECT,
    [{ codeAgentId: support.id, agentKey: "papers", score: 0.9, source: "name" }],
    NOW,
  );
  assert.deepEqual(await links(), [["agents/support", "papers", "name"]]);
});
