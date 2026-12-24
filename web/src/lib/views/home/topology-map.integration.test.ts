import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { resetConfigForTests } from "@/config";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { readTopologyMap } from "./overview-reads";

/**
 * The Overview map's read (`readTopologyMap`): the systems of the isometric map (here an LLM
 * provider) only with `isometricMap` on, and the agents' map still drawn when that extra read fails.
 */

const ORGANIZATION = { id: "22222222-2222-4222-8222-222222222222", name: "Acme", slug: "acme" };
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const T0 = Date.parse("2026-11-10T00:00:00.000Z");
const FLAG = "FF_ISOMETRIC_MAP";
const saved = process.env[FLAG];

afterEach(() => {
  if (saved === undefined) delete process.env[FLAG];
  else process.env[FLAG] = saved;
  resetConfigForTests();
});

test("the map reads the LLM providers only with isometricMap on", async () => {
  const { client, db } = await seeded();
  try {
    assert.deepEqual(await kinds(db, "1"), ["agent", "llm"]);
    assert.deepEqual(await kinds(db, "0"), ["agent"], "off, the map reads what it read before");
  } finally {
    await client.close();
  }
});

test("when the isometric map's extra read fails, the agents' map still draws", async () => {
  const { client, db } = await seeded();
  try {
    await client.exec("alter table event_metrics rename to event_metrics_gone");
    assert.deepEqual(await kinds(db, "1"), ["agent"]);
  } finally {
    await client.close();
  }
});

test("a linked MCP server has the repository of its code and the result of its newest eval run", async () => {
  const { client, db } = await seeded();
  const OTHER = "33333333-3333-4333-8333-333333333333";
  // `docs` is linked in this project; `gone` to a server that is no longer in the code; `theirs` in another project.
  await insertOtelSpans(
    PROJECT_ID,
    ["docs", "gone", "theirs"].map((mcpServer, i) =>
      span(10 + i, {
        name: "tools/call x",
        kind: 2,
        mcpServer,
        mcpRole: "provided",
        agentKey: null,
      }),
    ),
    db as unknown as NonNullable<Parameters<typeof insertOtelSpans>[2]>,
  );
  const server = (id: number, projectId: string, key: string, status: string) => `
    insert into code_mcp_servers (id, project_id, repository_id, folder, language, entry_point, framework, status, detected_at_sha)
      values ('44444444-4444-4444-8444-00000000000${id}', '${projectId}', 7, '', 'python', '${key}.py', 'fastmcp', '${status}', 'abc');
    insert into code_mcp_server_links (server_id, project_id, server_key, source, confidence)
      values ('44444444-4444-4444-8444-00000000000${id}', '${projectId}', '${key}', 'tools', 1);`;
  try {
    await client.exec(`
      insert into projects (id, organization_id, name, slug) values ('${OTHER}', '${ORGANIZATION.id}', 'Other', 'other');
      insert into project_repositories (project_id, repository_id, full_name, default_branch, linked_by)
        values ('${PROJECT_ID}', 7, 'acme/docs', 'main', 'test'), ('${OTHER}', 7, 'acme/docs', 'main', 'test');
      ${server(1, PROJECT_ID, "docs", "detected")}
      ${server(2, PROJECT_ID, "gone", "missing")}
      ${server(3, OTHER, "theirs", "detected")}`);
    const repos = async () => {
      const graph = await map(db, "1");
      return Object.fromEntries(
        graph.nodes.filter((node) => node.kind === "mcp").map((node) => [node.key, node.repo]),
      );
    };
    assert.deepEqual(await repos(), { docs: "acme/docs", gone: null, theirs: null });

    const run = (id: number, project: string, serverId: number, at: number, results: string[]) =>
      client.exec(`
        insert into eval_experiments (id, project_id, organization_id, sandbox_version_id, target_kind,
          mcp_server_id, git_commit, git_dirty, params, trials_per_case, case_versions,
          scorer_snapshots, started_by, state, created_at, finished_at)
        values ('77777777-7777-4777-8777-00000000000${id}', '${project}', '${ORGANIZATION.id}',
          '55555555-5555-4555-8555-555555555555', 'mcp_task',
          '44444444-4444-4444-8444-00000000000${serverId}', 'abc', false, '{}', 1, '[]', '{}',
          'test', 'completed', '${new Date(T0 + at).toISOString()}', '${new Date(T0 + at).toISOString()}');
        ${results
          .map(
            (
              result,
              n,
            ) => `insert into eval_trials (experiment_id, case_version_id, position, index, state, result)
              values ('77777777-7777-4777-8777-00000000000${id}', '66666666-6666-4666-8666-00000000000${n}', ${n}, 0, 'done', '${result}');`,
          )
          .join("\n")}`);
    await run(1, PROJECT_ID, 1, 1_000, ["fail", "fail"]);
    await run(2, PROJECT_ID, 1, 2_000, ["pass", "pass", "fail", "invalid"]);
    await run(3, OTHER, 3, 3_000, ["pass"]);
    const evals = Object.fromEntries(
      (await map(db, "1")).nodes
        .filter((node) => node.kind === "mcp")
        .map((node) => [node.key, node.evals]),
    );
    assert.deepEqual(evals, { docs: { correct: 2 / 3, cases: 4 }, gone: null, theirs: null });
  } finally {
    await client.close();
  }
});

async function kinds(db: ReturnType<typeof getDb>, flag: string): Promise<string[]> {
  return (await map(db, flag)).nodes.map((node) => node.kind).sort();
}

function map(db: ReturnType<typeof getDb>, flag: string) {
  process.env[FLAG] = flag;
  resetConfigForTests();
  return readTopologyMap({
    projectId: PROJECT_ID,
    organization: ORGANIZATION,
    current: { since: new Date(T0), until: new Date(T0 + 86_400_000) },
    before: { since: new Date(T0 - 86_400_000), until: new Date(T0) },
    now: new Date(T0 + 86_400_000),
    db,
  } as Parameters<typeof readTopologyMap>[0]);
}

async function seeded(): Promise<{ client: PGlite; db: ReturnType<typeof getDb> }> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION.id}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug)
      values ('${PROJECT_ID}', '${ORGANIZATION.id}', 'Agent', 'agent');
  `);
  const db = drizzle(client, { schema }) as unknown as ReturnType<typeof getDb>;
  await insertOtelSpans(
    PROJECT_ID,
    [
      span(1, { name: "invoke_agent main", operationName: "invoke_agent" }),
      span(2, {
        name: "chat",
        spanClass: "llm_call",
        providerName: "anthropic",
        parentSpanId: "1".padStart(16, "0"),
      }),
    ],
    db as unknown as NonNullable<Parameters<typeof insertOtelSpans>[2]>,
  );
  return { client, db };
}

function span(index: number, overrides: Partial<NewOtelSpan>): NewOtelSpan {
  return {
    id: `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
    projectId: PROJECT_ID,
    receivedAt: new Date(T0 + 1_000),
    traceId: "1".padStart(32, "0"),
    spanId: String(index).padStart(16, "0"),
    parentSpanId: null,
    name: "span",
    kind: 1,
    spanClass: "other",
    startedAt: new Date(T0 + 1_000 + index),
    endedAt: new Date(T0 + 1_050 + index),
    durationMs: 50,
    statusCode: 1,
    agentKey: "main",
    agentSource: "sdk",
    experimentAttrs: {},
    attributes: {},
    attrsTruncated: false,
    ...overrides,
  } as NewOtelSpan;
}
