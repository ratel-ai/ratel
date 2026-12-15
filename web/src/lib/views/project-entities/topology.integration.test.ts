import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { createDrizzleAgentStore } from "../agents/adapters/drizzle-store";
import { getMcpServer } from "../mcp-servers/queries";
import { readTopology, type Topology } from "./topology";

/**
 * One project: `claude` hands work twice to `Explore` and once to `Plan`;
 * `claude` calls `board` three times (one failed), `Explore` calls `docs` once,
 * and one `docs` call names no agent. `board` records its own side of one call.
 * Outside the read: a call before the window and another project's call.
 */

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
/**
 * Each seed is a project of its own: the test process's ClickHouse keeps the spans of the earlier
 * tests, and the tests reuse span ids.
 */
let PROJECT_ID = "11111111-1111-4111-8111-111111111111";
let seeds = 0;
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const DAY = 86_400_000;
const T0 = Date.parse("2026-11-10T00:00:00.000Z");
const WINDOW = { since: new Date(T0), until: new Date(T0 + 3 * DAY) };

type TestDb = NonNullable<Parameters<typeof insertOtelSpans>[2]> &
  Pick<ReturnType<typeof getDb>, "execute">;

test("agents, sub-agents and servers come back with exact counts", async () => {
  const { client, db } = await seeded();
  try {
    const graph = await read(db);
    assert.deepEqual(counts(graph), {
      project: 1,
      "agent:claude": 2,
      "agent:Explore": 2,
      "agent:Plan": 1,
      "mcp:board": 3,
      "mcp:docs": 2,
    });
    assert.deepEqual(edges(graph), {
      "agent:claude > mcp:board": [3, 1],
      "agent:claude > agent:Explore": [2, null],
      "agent:claude > agent:Plan": [1, null],
      "agent:Explore > mcp:docs": [1, 0],
      "project > mcp:docs": [1, 0],
    });
    assert.equal(graph.nodes.find((node) => node.id === "mcp:board")?.failing, true);
  } finally {
    await client.close();
  }
});

test("a hidden agent does not appear and a merged agent counts as its target", async () => {
  const { client, db } = await seeded();
  try {
    await client.exec(`
      insert into agent_overrides (project_id, agent_key, display_name, hidden, merged_into, updated_by) values
        ('${PROJECT_ID}', 'Plan', null, true, null, 'test'),
        ('${PROJECT_ID}', 'Explore', null, false, 'claude', 'test'),
        ('${PROJECT_ID}', 'claude', 'Main agent', false, null, 'test');
    `);
    const graph = await read(db);
    assert.deepEqual(counts(graph), {
      project: 1,
      "agent:claude": 2,
      "mcp:board": 3,
      "mcp:docs": 2,
    });
    assert.deepEqual(edges(graph), {
      "agent:claude > mcp:board": [3, 1],
      "agent:claude > mcp:docs": [1, 0],
      "project > mcp:docs": [1, 0],
    });
    assert.equal(graph.nodes.find((node) => node.id === "agent:claude")?.name, "Main agent");
  } finally {
    await client.close();
  }
});

test("a call only the server recorded comes from its parent's agent", async () => {
  const { client, db } = await seeded();
  try {
    await insertOtelSpans(
      PROJECT_ID,
      [
        span(20, 600, 1, { ...provided("own"), parentSpanId: spanId(1) }),
        span(21, 700, 1, { ...provided("own", true), parentSpanId: spanId(4) }),
        span(22, 800, 9, provided("own")),
      ],
      db,
    );
    const graph = await read(db);
    assert.equal(counts(graph)["mcp:own"], 3);
    const own = Object.entries(edges(graph)).filter(([edge]) => edge.endsWith("mcp:own"));
    assert.deepEqual(Object.fromEntries(own), {
      "agent:claude > mcp:own": [1, 0],
      "agent:Explore > mcp:own": [1, 1],
      "project > mcp:own": [1, 0],
    });
    const page = await getMcpServer(
      PROJECT_ID,
      { key: "own", role: "provided" },
      { ...WINDOW, environment: null },
      db,
    );
    assert.deepEqual(
      (page?.agents ?? []).map(({ agent, calls }) => [agent, calls]).sort(),
      [
        ["Explore", 1],
        ["claude", 1],
        [null, 1],
      ].sort(),
      "the same callers as the MCP server's page",
    );
  } finally {
    await client.close();
  }
});

test("a client call with no agent of its own comes from its parent's agent, through the merges", async () => {
  const { client, db } = await seeded();
  try {
    await insertOtelSpans(
      PROJECT_ID,
      [span(20, 600, 1, { ...call("split"), parentSpanId: spanId(4) })],
      db,
    );
    assert.deepEqual(edges(await read(db))["agent:Explore > mcp:split"], [1, 0]);
    assert.equal(counts(await read(db)).project, 1, "still only the call with no agent at all");
    await client.exec(`
      insert into agent_overrides (project_id, agent_key, display_name, hidden, merged_into, updated_by)
      values ('${PROJECT_ID}', 'Explore', null, false, 'claude', 'test');
    `);
    assert.deepEqual(edges(await read(db))["agent:claude > mcp:split"], [1, 0]);
  } finally {
    await client.close();
  }
});

test("a call both sides recorded counts once", async () => {
  // Beside the seed's three calls of `claude` to `board`, at 100 and 200 in trace 1.
  const counted = await boardEdges([
    // Under the client's span, at another time: the two clocks differ.
    span(20, 9_000, 1, { ...provided("board"), parentSpanId: spanId(3) }),
    // Under a transport span of the client.
    span(21, 105, 1, { agentKey: "claude", agentSource: "sdk", parentSpanId: spanId(2) }),
    span(22, 110, 1, { ...provided("board"), parentSpanId: spanId(21) }),
  ]);
  assert.deepEqual(counted, { "agent:claude > mcp:board": [3, 1] });
});

test("a server-only call in another trace counts, beside a client call to the same server", async () => {
  assert.deepEqual(await boardEdges([span(20, 100, 9, provided("board"))]), {
    "agent:claude > mcp:board": [3, 1],
    "project > mcp:board": [1, 0],
  });
});

test("two server-only calls beside one matched pair count three", async () => {
  const counted = await serverEdges("solo", [
    span(20, 100, 8, call("solo", "claude")),
    span(21, 110, 8, { ...provided("solo"), parentSpanId: spanId(20) }),
    // Same trace and time as the pair, and another trace.
    span(22, 115, 8, provided("solo")),
    span(23, 120, 9, provided("solo")),
  ]);
  assert.deepEqual(counted, { "agent:claude > mcp:solo": [1, 0], "project > mcp:solo": [2, 0] });
});

test("two calls in one trace count two: at another time, of another tool, of another caller", async () => {
  const client = span(20, 100, 1, call("solo", "claude"));
  const under = (parent: number) => ({ ...provided("solo"), parentSpanId: spanId(parent) });
  assert.deepEqual(await serverEdges("solo", [client, span(21, 700, 1, under(1))]), {
    "agent:claude > mcp:solo": [2, 0],
  });
  assert.deepEqual(
    await serverEdges("solo", [
      client,
      span(21, 110, 1, { ...under(1), name: "tools/call write" }),
    ]),
    { "agent:claude > mcp:solo": [2, 0] },
  );
  assert.deepEqual(await serverEdges("solo", [client, span(21, 110, 1, under(4))]), {
    "agent:claude > mcp:solo": [1, 0],
    "agent:Explore > mcp:solo": [1, 0],
  });
});

test("parallel calls of one tool with no parent link pair one to one", async () => {
  const parallel = [
    span(20, 100, 1, call("solo", "claude")),
    span(21, 101, 1, call("solo", "claude")),
    span(22, 110, 1, provided("solo")),
    span(23, 111, 1, provided("solo", true)),
  ];
  assert.deepEqual(await serverEdges("solo", parallel), { "agent:claude > mcp:solo": [2, 0] });
  assert.deepEqual(await serverEdges("solo", [...parallel, span(24, 112, 1, provided("solo"))]), {
    "agent:claude > mcp:solo": [2, 0],
    // No client call failed, so the failed span is the one that is left.
    "project > mcp:solo": [1, 1],
  });
});

test("a caller's server calls never spend another caller's client calls", async () => {
  const from = (agentKey: string) => ({ ...provided("solo"), agentKey, agentSource: "sdk" });
  const counted = await serverEdges("solo", [
    span(20, 100, 8, call("solo", "a")),
    span(21, 101, 8, call("solo", "b")),
    span(22, 102, 8, from("a")),
    span(23, 103, 8, from("a")),
  ]);
  assert.deepEqual(counted, { "agent:a > mcp:solo": [2, 0], "agent:b > mcp:solo": [1, 0] });
});

test("two server calls under one client call are two calls", async () => {
  const under = { ...provided("solo"), parentSpanId: spanId(20) };
  const counted = await serverEdges("solo", [
    span(20, 100, 8, call("solo", "a")),
    span(21, 101, 8, under),
    span(22, 102, 8, under),
  ]);
  assert.deepEqual(counted, { "agent:a > mcp:solo": [2, 0] });
});

test("when only one side knows the caller, the call is that caller's", async () => {
  const known = { ...provided("solo"), agentKey: "a", agentSource: "sdk" };
  assert.deepEqual(
    await serverEdges("solo", [span(20, 100, 8, call("solo")), span(21, 101, 8, known)]),
    { "agent:a > mcp:solo": [1, 0] },
  );
});

test("each system has its kind, repository, cost, p95 and evals; providers and MCP clients are nodes", async () => {
  const { client, db } = await seeded();
  try {
    await seedSystems(client, db);
    const graph = await read(db);
    const node = (id: string) => graph.nodes.find((each) => each.id === id);
    assert.equal(node("agent:claude")?.kind, "agent");
    assert.equal(node("agent:nightly")?.kind, "workflow", "a root invoke_workflow is a workflow");
    assert.deepEqual(
      ["agent:claude", "agent:Explore", "agent:Plan", "agent:nightly", "mcp:board"].map(
        (id) => node(id)?.repo ?? null,
      ),
      ["acme/agents", "acme/agents", null, null, null],
      "the linked agent and its sub-agents are in the repository; the others are not",
    );
    assert.deepEqual(
      { count: node("llm:anthropic")?.count, errorRate: node("llm:anthropic")?.errorRate },
      { count: 3, errorRate: 1 / 3 },
    );
    assert.equal(node("llm:anthropic")?.costUsd, 0.8, "the cost pipeline's figure, not the spans'");
    assert.equal(node("agent:claude")?.costUsd, 0.5, "the price of its calls");
    assert.equal(node("agent:nightly")?.costUsd, 0.25);
    assert.equal(node("agent:Plan")?.costUsd, null, "no priced call");
    assert.equal(node("mcp:board")?.p95Ms, 50);
    assert.equal(node("agent:claude")?.p95Ms !== null, true);
    assert.deepEqual(node("agent:claude")?.evals, { correct: 2 / 3, cases: 3 });
    assert.equal(node("agent:Explore")?.evals, null, "evals follow the code agent, not its repo");
    assert.deepEqual(
      { kind: node("client:codex")?.kind, count: node("client:codex")?.count },
      { kind: "client", count: 2 },
    );
    const all = edges(graph);
    assert.deepEqual(all["agent:claude > llm:anthropic"], [2, 1]);
    assert.deepEqual(all["agent:nightly > llm:anthropic"], [1, 0]);
    assert.deepEqual(all["client:codex > mcp:board"], [2, 1]);
    assert.deepEqual(all["client:claude-code > mcp:board"], [1, 0]);
  } finally {
    await client.close();
  }
});

const boardEdges = (spans: NewOtelSpan[]) => serverEdges("board", spans);

/** The seed's edges to one server, with more spans. */
async function serverEdges(server: string, spans: NewOtelSpan[]) {
  const { client, db } = await seeded();
  try {
    await insertOtelSpans(PROJECT_ID, spans, db);
    return Object.fromEntries(
      Object.entries(edges(await read(db))).filter(([edge]) => edge.endsWith(`mcp:${server}`)),
    );
  } finally {
    await client.close();
  }
}

function read(db: TestDb): Promise<Topology> {
  return readTopology(PROJECT_ID, WINDOW, { agents: createDrizzleAgentStore(db), db });
}

function counts(graph: Topology): Record<string, number> {
  return Object.fromEntries(graph.nodes.map((node) => [node.id, node.count]));
}

function edges(graph: Topology): Record<string, [number, number | null]> {
  return Object.fromEntries(
    graph.edges.map((edge) => [`${edge.from} > ${edge.to}`, [edge.count, edge.errors]]),
  );
}

// — Seed ———————————————————————————————————————————————————————————————————

const call = (server: string, agentKey?: string, failed = false): Partial<NewOtelSpan> => ({
  name: "execute_tool search",
  spanClass: "tool",
  mcpServer: server,
  mcpRole: "consumed",
  ...(agentKey ? { agentKey, agentSource: "sdk" } : {}),
  ...(failed ? { statusCode: 2 } : {}),
});

const provided = (server: string, failed = false): Partial<NewOtelSpan> => ({
  name: "tools/call search",
  spanClass: "tool",
  mcpServer: server,
  mcpRole: "provided",
  ...(failed ? { statusCode: 2 } : {}),
});

/**
 * Beside the seed: a workflow `nightly`; three Anthropic calls (two of `claude`, one failed, and one
 * of `nightly`), priced on the spans and by the cost pipeline, which has one more call; three server-side `board` calls from two MCP clients;
 * `claude` linked to `acme/agents` with `Explore` as its sub-agent; a newest eval run of its
 * sandbox with 2 of 3 cases correct, and an older one.
 */
async function seedSystems(client: PGlite, db: TestDb): Promise<void> {
  const llm = (agentKey: string, cost: string, failed = false): Partial<NewOtelSpan> => ({
    name: "chat claude",
    spanClass: "llm_call",
    providerName: "anthropic",
    agentKey,
    agentSource: "sdk",
    costUsd: cost,
    ...(failed ? { statusCode: 2 } : {}),
  });
  const served = (mcpClient: string, failed = false): Partial<NewOtelSpan> => ({
    ...provided("board", failed),
    mcpClient,
  });
  await insertOtelSpans(
    PROJECT_ID,
    [
      span(30, 1_000, 6, {
        name: "invoke_workflow nightly",
        operationName: "invoke_workflow",
        agentKey: "nightly",
        agentSource: "sdk",
      }),
      span(31, 1_100, 6, { ...llm("nightly", "0.25"), parentSpanId: spanId(30) }),
      span(32, 120, 1, llm("claude", "0.2")),
      span(33, 130, 1, llm("claude", "0.3", true)),
      span(34, 2_000, 7, served("codex")),
      span(35, 2_100, 7, served("codex", true)),
      span(36, 2_200, 7, served("claude-code")),
    ],
    db,
  );
  // The pipeline's rows of the three calls, and one more call it priced with no span.
  const priced = [
    [31, 6, 0.25],
    [32, 1, 0.2],
    [33, 1, 0.3],
    [37, 8, 0.05],
  ];
  for (const [index, trace, cost] of priced) {
    const eventId = `00000000-0000-4000-9000-${index.toString(16).padStart(12, "0")}`;
    await client.exec(`
      insert into events (id, project_id, received_at, occurred_at, provider, model, cost_usd, trace_id, span_id)
      values ('${eventId}', '${PROJECT_ID}', '${new Date(T0 + 1_000).toISOString()}',
        '${new Date(T0 + 1_000).toISOString()}', 'anthropic', 'claude', ${cost},
        '${trace.toString(16).padStart(32, "0")}', '${spanId(index)}');
      insert into event_metrics (event_id, project_id, event_time, tokens_by_category, splits, cost_usd, categorizer_version)
      values ('${eventId}', '${PROJECT_ID}', '${new Date(T0 + 1_000).toISOString()}', '{}', '{}', ${cost}, 1);
    `);
  }
  await client.exec(`
    insert into project_repositories (project_id, repository_id, full_name, default_branch, linked_by)
    values ('${PROJECT_ID}', 7, 'acme/agents', 'main', 'test');
    insert into code_agents (id, project_id, repository_id, folder, language, agent_key, name, entry_point,
      framework, detected_at_sha, status)
    values ('44444444-4444-4444-8444-444444444444', '${PROJECT_ID}', 7, '', 'typescript', 'claude',
      'Claude Main', 'src/index.ts', 'ai-sdk', 'abc', 'detected');
    insert into code_agent_links (code_agent_id, project_id, agent_key, source, confidence, sub_agents)
    values ('44444444-4444-4444-8444-444444444444', '${PROJECT_ID}', 'claude', 'manual', 1, '{Explore}');
  `);
  const run = async (id: string, at: number, results: string[]) => {
    await client.exec(`
      insert into eval_experiments (id, project_id, organization_id, sandbox_version_id, sandbox_name,
        git_commit, git_dirty, params, trials_per_case, case_versions, scorer_snapshots, started_by,
        state, created_at, finished_at)
      values ('${id}', '${PROJECT_ID}', '${ORGANIZATION_ID}', '55555555-5555-4555-8555-555555555555',
        'claude-main', 'abc', false, '{}', 1, '[]', '{}', 'test', 'completed',
        '${new Date(T0 + at).toISOString()}', '${new Date(T0 + at + 1).toISOString()}');
    `);
    for (const [position, result] of results.entries())
      await client.exec(`
        insert into eval_trials (experiment_id, case_version_id, position, index, state, result)
        values ('${id}', '66666666-6666-4666-8666-${position.toString(16).padStart(12, "0")}',
          ${position}, 0, 'done', '${result}');
      `);
  };
  await run("77777777-7777-4777-8777-000000000001", 1_000, ["fail", "fail", "fail"]);
  await run("77777777-7777-4777-8777-000000000002", 2_000, ["pass", "pass", "fail"]);
}

function spanId(index: number): string {
  return index.toString(16).padStart(16, "0");
}

async function seeded(): Promise<{ client: PGlite; db: TestDb }> {
  seeds += 1;
  PROJECT_ID = `11111111-1111-4111-8111-${String(seeds).padStart(12, "0")}`;
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent'),
      ('${OTHER_PROJECT_ID}', '${ORGANIZATION_ID}', 'Other', 'other');
  `);
  const db = drizzle(client, { schema }) as unknown as TestDb;
  const invoke = (name: string, caller?: string): Partial<NewOtelSpan> => ({
    name: `invoke_agent ${name}`,
    operationName: "invoke_agent",
    agentKey: name,
    agentSource: "sdk",
    ...(caller ? { callerAgentKey: caller } : {}),
  });
  await insertOtelSpans(
    PROJECT_ID,
    [
      span(1, 0, 1, invoke("claude")),
      span(2, 100, 1, call("board", "claude", true)),
      span(3, 200, 1, call("board", "claude")),
      span(4, 300, 1, invoke("Explore", "claude")),
      span(5, 400, 1, call("docs", "Explore")),
      span(6, 500, 1, invoke("Plan", "claude")),
      span(7, DAY, 2, invoke("claude")),
      span(8, DAY + 100, 2, call("board", "claude")),
      span(9, DAY + 110, 2, provided("board")),
      span(10, DAY + 200, 2, invoke("Explore", "claude")),
      span(11, DAY + 300, 3, call("docs")),
      span(12, -DAY, 4, call("board", "claude")),
    ],
    db,
  );
  await insertOtelSpans(
    OTHER_PROJECT_ID,
    [span(13, 0, 5, { projectId: OTHER_PROJECT_ID, ...call("board", "claude") })],
    db,
  );
  return { client, db };
}

function span(
  index: number,
  at: number,
  trace: number,
  overrides: Partial<NewOtelSpan>,
): NewOtelSpan {
  return {
    id: `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
    projectId: PROJECT_ID,
    receivedAt: new Date(T0 + at),
    traceId: trace.toString(16).padStart(32, "0"),
    spanId: spanId(index),
    parentSpanId: null,
    name: "span",
    kind: 1,
    spanClass: "other",
    startedAt: new Date(T0 + at),
    endedAt: new Date(T0 + at + 50),
    durationMs: 50,
    statusCode: 1,
    serviceName: null,
    scopeName: "fixture",
    operationName: null,
    providerName: null,
    model: null,
    inputTokens: null,
    outputTokens: null,
    cachedTokens: null,
    reasoningTokens: null,
    costUsd: null,
    searchOrigin: null,
    searchTarget: null,
    searchQuery: null,
    searchTopK: null,
    searchHitCount: null,
    experimentName: null,
    experimentArm: null,
    experimentRole: null,
    experimentAttrs: {},
    attributes: {},
    attrsTruncated: false,
    ...overrides,
  };
}
