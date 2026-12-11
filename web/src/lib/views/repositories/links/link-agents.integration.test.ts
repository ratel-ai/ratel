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
const BELUGA = "33333333-3333-4333-8333-333333333333";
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

type SpanExtra = { project?: string; scope?: string; provider?: string; caller?: string };

/** One span of an agent key, an hour before {@link NOW}. */
async function span(
  agentKey: string,
  attributes: Record<string, string> = {},
  model?: string,
  extra: SpanExtra = {},
) {
  await client.query(
    `insert into otel_spans (id, project_id, trace_id, span_id, name, kind, span_class, started_at, ended_at, duration_ms, status_code, model, attributes, agent_key, scope_name, provider_name, caller_agent_key)
     values ($1, $2, $3, $4, 'work', 1, 'other', $5, $5, 1, 0, $6, $7, $8, $9, $10, $11)`,
    [
      randomUUID(),
      extra.project ?? PROJECT,
      randomUUID().replaceAll("-", ""),
      randomUUID().replaceAll("-", "").slice(0, 16),
      new Date(NOW.getTime() - 60 * 60_000),
      model ?? null,
      JSON.stringify(attributes),
      agentKey,
      extra.scope ?? null,
      extra.provider ?? null,
      extra.caller ?? null,
    ],
  );
}

const store = () => codeAgentLinkStore(db);
const link = (projectId: string) => linkCodeAgents(projectId, { ...store(), now: () => NOW });
const drain = () =>
  linkUnlinkedAgents({
    projectsWithUnlinked: () => store().projectsWithUnlinked(),
    // The Beluga project is linked by its own test.
    enabled: async (projectId) => projectId === PROJECT,
    link,
  });

async function links(projectId = PROJECT) {
  const { rows } = await client.query<{ folder: string; agent_key: string; source: string }>(
    `select a.folder, l.agent_key, l.source from code_agent_links l join code_agents a on a.id = l.code_agent_id
     where l.project_id = $1 order by a.folder`,
    [projectId],
  );
  return rows.map((row) => [row.folder, row.agent_key, row.source]);
}

async function conflicts(projectId = PROJECT) {
  const { rows } = await client.query<{ folder: string; kind: string; text: string }>(
    `select a.folder, c.kind, c.text from code_agent_link_conflicts c join code_agents a on a.id = c.code_agent_id
     where c.project_id = $1 order by a.folder`,
    [projectId],
  );
  return rows.map((row) => [row.folder, row.kind, row.text]);
}

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema: platform }) as unknown as ReturnType<typeof getDb>;
  await client.exec(
    `insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agents', 'agents'), ('${BELUGA}', '${ORG}', 'Beluga', 'beluga');`,
  );
  // The real shape of beluga-labs/beluga: one Claude Agent SDK agent with no model in the code.
  await createDrizzleCodeAgentStore(db).save(
    { projectId: BELUGA, repositoryId: 7, sha: "b".repeat(40), now: NOW },
    [
      {
        folder: "",
        language: "typescript",
        status: "detected",
        manual: {},
        fields: fields({
          name: "beluga",
          entryPoint: "src/agent/runtime/claude/runner.ts",
          framework: "claude-agent-sdk",
          tools: [tool("send_chat"), { ...tool("beluga"), kind: "mcp" as const }],
        }),
      },
    ],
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
  // Every agent of the project has a link: the next run has no more to do there.
  assert.deepEqual(await store().projectsWithUnlinked(), [BELUGA]);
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
  // The other agent says why it has no link; the manual one has nothing to explain.
  const [research, ...rest] = await conflicts();
  assert.deepEqual(rest, []);
  assert.deepEqual(research.slice(0, 2), ["agents/research", "weak"]);
});

test("a key the scoring gives to another agent leaves the old one: one agent per key", async () => {
  await client.query("delete from code_agent_links");
  const ids = await client.query<{ id: string; folder: string }>(
    "select id, folder from code_agents where project_id = $1 order by folder",
    [PROJECT],
  );
  const [research, support] = ids.rows;
  const save = store().save;
  const one = (codeAgentId: string, score: number, source: "tools" | "name") => ({
    links: [{ codeAgentId, agentKey: "papers", score, source, reasons: [], subAgents: [] }],
    unlinked: [],
  });
  await save(PROJECT, one(research.id, 0.6, "tools"), NOW);
  await save(PROJECT, one(support.id, 0.9, "name"), NOW);
  assert.deepEqual(await links(), [["agents/support", "papers", "name"]]);
});

test("Beluga's agent links to claude by its framework, with no manual step, and keeps why", async () => {
  const claude = { project: BELUGA, scope: "beluga", provider: "anthropic" };
  await span("claude", {}, "claude-opus-5-5", claude);
  await span("claude", { "gen_ai.tool.name": "Read" }, undefined, claude);
  await span("codex", {}, "gpt-5.5", { project: BELUGA, provider: "openai" });
  for (const sub of ["Explore", "Plan", "code-reviewer", "fork"]) {
    await span(sub, {}, undefined, { ...claude, caller: "claude" });
  }

  assert.deepEqual(await link(BELUGA), { linked: 1 });
  assert.deepEqual(await links(BELUGA), [["", "claude", "framework"]]);
  const { rows } = await client.query<{
    reasons: { signal: string; text: string }[];
    sub_agents: string[];
  }>("select reasons, sub_agents from code_agent_links where project_id = $1", [BELUGA]);
  assert.deepEqual(rows[0].sub_agents, ["Explore", "Plan", "code-reviewer", "fork"]);
  assert.deepEqual(
    rows[0].reasons.map((reason) => reason.text),
    [
      "same framework (claude-agent-sdk)",
      "same provider (anthropic)",
      "only code agent in the repo",
    ],
  );
  assert.deepEqual(await conflicts(BELUGA), []);
});

test("a manual link is never replaced, even by a stronger scored match", async () => {
  await client.query(
    `update code_agent_links set agent_key = 'codex', source = 'manual', confidence = 1 where project_id = $1`,
    [BELUGA],
  );
  await link(BELUGA);
  assert.deepEqual(await links(BELUGA), [["", "codex", "manual"]]);
});
