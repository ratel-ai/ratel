import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { type ConfigOverride, resolveConfig } from "@/config";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import { withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "@/lib/platform/clickhouse/test-support";
import type { getDb } from "@/lib/platform/db/client";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  getMcpServer,
  listMcpEnvironments,
  listMcpServers,
  type McpServerWindow,
  projectsWithMcpSpans,
} from "../mcp-servers/queries";
import { clickHouseAgentMcpCalls, clickHouseMcpServers } from "./clickhouse-mcp";
import {
  countAgentMcpServers,
  getMcpServerDetailExtras,
  listAgentMcpCalls,
  listAgentToolFailures,
  listAgentTools,
  listMcpServerExtras,
} from "./queries";
import { readTopology } from "./topology";
import { createTopologyReads } from "./topology-reads";

/**
 * RTL-18: the MCP part of the Overview map read from ClickHouse gives the rows of Postgres: the
 * servers list (`listMcpServers`) and the calls per agent and server (`listAgentMcpCalls`, whose
 * rule `call-pairing.integration.test.ts` checks against a brute-force matcher). The spans reach
 * both stores through the dual write. Against `TEST_CLICKHOUSE_URL`; without it, nothing runs here.
 */

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const T0 = Date.parse("2026-11-10T00:00:00.000Z");
const HOUR = 3_600_000;
const WINDOW = { since: new Date(T0), until: new Date(T0 + 24 * HOUR) };
const TRACES = 300;
const SERVERS = ["docs", "search-mcp", "files", "Ünicode-srv"];
const CALLERS = ["a", "b", null];

type Db = NonNullable<Parameters<typeof insertOtelSpans>[2]> &
  Pick<ReturnType<typeof getDb>, "execute">;

const skip = CLICKHOUSE_SKIP;
let ch: TestClickHouse;
let restore: () => Promise<void>;
let client: PGlite;
let db: Db;

before(async () => {
  if (skip) return;
  ch = await createTestClickHouse();
  restore = await setClickHouseForWrites(ch.settings);
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent'),
      ('${OTHER_PROJECT_ID}', '${ORGANIZATION_ID}', 'Other', 'other');
  `);
  db = drizzle(client, { schema }) as unknown as Db;
  const spans = randomSpans(generator(17));
  for (let start = 0; start < spans.length; start += 1_000)
    await insertOtelSpans(PROJECT_ID, spans.slice(start, start + 1_000), db);
  // Another project's MCP calls, in the same traces and window: never read.
  await insertOtelSpans(
    OTHER_PROJECT_ID,
    spans.slice(0, 300).map((span) => ({
      ...span,
      id: span.id.replace("00000000-", "99999999-"),
      projectId: OTHER_PROJECT_ID,
      statusCode: 2,
    })),
    db,
  );
});

after(async () => {
  if (skip) return;
  await client?.close();
  await restore();
  await ch.drop();
});

test("ClickHouse gives the Postgres calls per agent and server: pairs, clusters, parents' agents, merges and environments", {
  skip,
}, async () => {
  const fromClickHouse = clickHouseAgentMcpCalls(ch.client);
  const cases: [string, typeof WINDOW & { environment?: string }, Map<string, string>][] = [
    ["the window", WINDOW, new Map()],
    ["b merged into a", WINDOW, new Map([["b", "a"]])],
    ["staging", { ...WINDOW, environment: "staging" }, new Map()],
    [
      "half the window",
      { since: new Date(T0 + 6 * HOUR), until: new Date(T0 + 13 * HOUR) },
      new Map(),
    ],
  ];
  for (const [name, window, merges] of cases) {
    const expected = await listAgentMcpCalls(PROJECT_ID, window, merges, db);
    assert.ok(expected.length > 4, name);
    assert.deepEqual(
      sorted(await fromClickHouse(PROJECT_ID, window, merges)),
      sorted(expected),
      name,
    );
  }
  const whole = await listAgentMcpCalls(PROJECT_ID, WINDOW, new Map(), db);
  // The seed has what the rule decides on: unknown callers, and an agent read from a parent span.
  assert.ok(whole.some((row) => row.agent === null));
  assert.ok(whole.some((row) => row.agent === "parent-agent"));
});

test("ClickHouse gives the Postgres servers list: each side's stats, sessions, versions and environments", {
  skip,
}, async () => {
  const fromClickHouse = clickHouseMcpServers(ch.client);
  const windows: McpServerWindow[] = [WINDOW, { ...WINDOW, environment: "staging" }];
  for (const window of windows) {
    const expected = await withTelemetryReads("postgres", () =>
      listMcpServers(PROJECT_ID, window, db),
    );
    assert.ok(expected.servers.length >= SERVERS.length * 2 - 1);
    assert.ok(expected.servers.some((row) => row.version !== null));
    assert.deepEqual(await fromClickHouse(PROJECT_ID, window), expected, window.environment ?? "");
  }
});

test("RTL-2248: a server's page, the environments, the list and the nav check read ClickHouse as Postgres", {
  skip,
}, async () => {
  const both = async <T>(name: string, read: () => Promise<T>): Promise<T> => {
    const expected = await withTelemetryReads("postgres", read);
    const actual = await withTelemetryReads("clickhouse", read);
    assert.deepEqual(actual, expected, name);
    return expected;
  };
  const windows: McpServerWindow[] = [
    WINDOW,
    { ...WINDOW, environment: "staging" },
    { since: new Date(T0 + 6 * HOUR), until: new Date(T0 + 13 * HOUR) },
  ];
  let detailed = 0;
  for (const window of windows) {
    const label = `${window.environment ?? ""} ${window.since.toISOString()}`;
    await both(`listMcpServers ${label}`, () => listMcpServers(PROJECT_ID, window, db));
    await both(`listMcpEnvironments ${label}`, () => listMcpEnvironments(PROJECT_ID, window, db));
    for (const key of [...SERVERS, "none"])
      for (const role of [undefined, "provided", "consumed"] as const) {
        const detail = await both(`getMcpServer ${key} ${role} ${label}`, () =>
          getMcpServer(PROJECT_ID, { key, ...(role ? { role } : {}) }, window, db),
        );
        if (detail && detail.tools.length > 0 && detail.agents.length > 0) detailed++;
      }
  }
  assert.ok(detailed > 10, "server pages with tools and agents");
  const projects = await both("projectsWithMcpSpans", () =>
    projectsWithMcpSpans(
      ["44444444-4444-4444-8444-444444444444", PROJECT_ID, OTHER_PROJECT_ID],
      db,
      new Date(T0 + 24 * HOUR),
    ),
  );
  assert.deepEqual(projects, [PROJECT_ID, OTHER_PROJECT_ID]);
});

test("RTL-2248: the agents' tools and failures, the MCP counts and the servers' extras read ClickHouse as Postgres", {
  skip,
}, async () => {
  const both = async <T>(name: string, read: () => Promise<T>): Promise<T> => {
    const expected = await withTelemetryReads("postgres", read);
    const actual = await withTelemetryReads("clickhouse", read);
    assert.deepEqual(actual, expected, name);
    return expected;
  };
  // An agent's own tool calls, two days on: an MCP tool by its prefixed name, a local one by its
  // span name, failures with a message, an input and an output to cut.
  const toolWindow = { since: new Date(T0 + 48 * HOUR), until: new Date(T0 + 72 * HOUR) };
  await insertOtelSpans(
    PROJECT_ID,
    Array.from({ length: 40 }, (_, n) =>
      span(
        "f".repeat(30) + n.toString(16).padStart(2, "0"),
        `00007fff${n.toString(16).padStart(8, "0")}`,
        T0 + 48 * HOUR + n * 60_000,
        {
          agentKey: n % 3 === 0 ? "b" : "a",
          agentSource: "sdk",
          spanClass: "tool",
          name: n % 2 === 0 ? "execute_tool mcp__docs__search" : "execute_tool lookup",
          mcpServer: n % 2 === 0 ? "docs" : null,
          mcpRole: n % 2 === 0 ? "consumed" : null,
          durationMs: 10 + ((n * 37) % 300),
          statusCode: n % 4 === 0 ? 2 : 1,
          attributes: {
            ...(n % 5 === 0 ? { "error.type": n % 10 === 0 ? "timeout" : "" } : {}),
            ...(n % 4 === 0 ? { "error.message": `failed ${"x".repeat(n * 30)}` } : {}),
            ...(n % 3 === 0 ? { "gen_ai.tool.call.arguments": { q: "y".repeat(700) } } : {}),
            "gen_ai.tool.call.result": `result ${n}`,
          },
        },
      ),
    ),
    db,
  );
  const windows: McpServerWindow[] = [
    WINDOW,
    { ...WINDOW, environment: "staging" },
    { since: new Date(T0 + 6 * HOUR), until: new Date(T0 + 13 * HOUR) },
    toolWindow,
  ];
  let failures = 0;
  for (const window of windows) {
    const label = `${window.environment ?? ""} ${window.since.toISOString()}`;
    for (const merges of [new Map<string, string>(), new Map([["b", "a"]])]) {
      await both(`countAgentMcpServers ${label}`, () =>
        countAgentMcpServers(PROJECT_ID, window, merges, db),
      );
      await both(`listAgentMcpCalls ${label}`, async () =>
        sorted(await listAgentMcpCalls(PROJECT_ID, window, merges, db)),
      );
    }
    for (const sources of [["a"], ["a", "b"], ["parent-agent"]]) {
      await both(`listAgentTools ${sources} ${label}`, async () =>
        (await listAgentTools(PROJECT_ID, sources, window, db))
          .map((row) => JSON.stringify(row))
          .sort(),
      );
      const failed = await both(`listAgentToolFailures ${sources} ${label}`, () =>
        listAgentToolFailures(PROJECT_ID, sources, window, db),
      );
      failures += failed.length;
    }
    const extras = await both(`listMcpServerExtras ${label}`, () =>
      listMcpServerExtras(PROJECT_ID, window, db),
    );
    for (const id of extras.keys()) {
      const [key = "", role = "consumed"] = id.split("|");
      await both(`getMcpServerDetailExtras ${id} ${label}`, () =>
        getMcpServerDetailExtras(
          PROJECT_ID,
          { key, role: role as "consumed" | "provided" },
          window,
          db,
        ),
      );
    }
  }
  assert.ok(failures > 5, "failed tool calls read");
  const tools = await listAgentTools(PROJECT_ID, ["a", "b"], toolWindow, db);
  assert.deepEqual(tools.map((row) => [row.tool, row.server]).sort(), [
    ["lookup", null],
    ["search", "docs"],
  ]);
});

test("with ClickHouse ready, the whole map reads ClickHouse: no statement to Postgres names a telemetry table", {
  skip,
}, async () => {
  const statements = recordStatements(client);
  try {
    const read = (telemetry: ConfigOverride["telemetry"]) => {
      statements.length = 0;
      const config = resolveConfig({ override: { telemetry } as ConfigOverride });
      return readTopology(
        PROJECT_ID,
        WINDOW,
        createTopologyReads(db as unknown as BoundReadDb, {
          config,
          client: async () => ch.client,
          failed: (error) => assert.fail(String(error)),
        }),
      ).then((topology) => ({ topology, statements: [...statements] }));
    };
    const off = await read({ clickhouse: { ...ch.settings, url: "" } });
    assert.ok(
      off.statements.some((text) => /\botel_spans\b/.test(text)),
      "without ClickHouse it reads Postgres",
    );
    const on = await read({ clickhouse: { ...ch.settings } });
    assert.deepEqual(on.topology, off.topology);
    assert.ok(on.topology.nodes.some((node) => node.kind === "mcp"));
    assert.ok(on.topology.edges.some((edge) => edge.kind === "handoff"));
    assert.ok(on.statements.length > 0, "the overrides still come from Postgres");
    assert.deepEqual(
      on.statements.filter((text) => /\botel_(spans|trace_summaries)\b/.test(text)),
      [],
    );
  } finally {
    statements.restore();
  }
});

/** Every statement the PGlite client runs from now on, until `restore`. */
function recordStatements(pglite: PGlite): string[] & { restore: () => void } {
  const statements = [] as unknown as string[] & { restore: () => void };
  const { query, exec } = pglite;
  pglite.query = ((text: string, ...rest: unknown[]) => {
    statements.push(text);
    return (query as (...args: unknown[]) => unknown).call(pglite, text, ...rest);
  }) as typeof pglite.query;
  pglite.exec = ((text: string, ...rest: unknown[]) => {
    statements.push(text);
    return (exec as (...args: unknown[]) => unknown).call(pglite, text, ...rest);
  }) as typeof pglite.exec;
  statements.restore = () => {
    pglite.query = query;
    pglite.exec = exec;
  };
  return statements;
}

function sorted<T extends { agent: string | null; server: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) =>
    `${a.server}|${a.agent ?? "~"}`.localeCompare(`${b.server}|${b.agent ?? "~"}`),
  );
}

// — Seed ————————————————————————————————————————————————————————————————————

/**
 * 300 traces of one server each: one or two clusters (apart in time, or of another tool) of up
 * to three client and three server calls; server calls whose parent is a client call; callers
 * a, b or none; client calls whose agent is their parent agent span's; failures by status and by
 * `error.type`; tool names from `gen_ai.tool.name` (with and without the server prefix) or the
 * span name; two environments, sessions and server versions.
 */
function randomSpans(random: (below: number) => number): NewOtelSpan[] {
  return Array.from({ length: TRACES }, (_, index) => {
    const server = SERVERS[index % SERVERS.length] ?? "docs";
    const trace = (index + 1).toString(16).padStart(32, "0");
    const id = (at: number) => (index * 100 + at + 1).toString(16).padStart(16, "0");
    const base = T0 + (index % 24) * HOUR + index * 7;
    const environment = index % 3 === 0 ? "staging" : "prod";
    const apart = random(2) === 0;
    const spans: NewOtelSpan[] = [];
    // An agent span with no MCP: the parent of the client calls that name no agent.
    const parent = span(trace, id(99), base - 50, {
      agentKey: "parent-agent",
      agentSource: "sdk",
      attributes: { "deployment.environment": environment },
    });
    spans.push(parent);
    for (let cluster = 0; cluster < 1 + random(2); cluster += 1) {
      const tool = apart ? "search" : `search-${cluster}`;
      const at = base + (apart ? cluster * 500 : 0);
      const clients = Array.from({ length: random(4) }, (_, n) => {
        const caller = CALLERS[random(3)] ?? null;
        return span(trace, id(cluster * 10 + n), at + n, {
          mcpServer: server,
          mcpRole: "consumed",
          name: random(2) === 0 ? `execute_tool ${tool}` : `MCP send tools/call ${tool}`,
          parentSpanId: caller === null && random(2) === 0 ? parent.spanId : null,
          ...(caller
            ? { agentKey: caller, agentSource: "sdk" as const, callerAgentKey: "parent-agent" }
            : {}),
          statusCode: random(4) === 0 ? 2 : 1,
          attributes: {
            "deployment.environment": environment,
            ...(random(3) === 0 ? { "gen_ai.tool.name": `mcp__${server}__${tool}` } : {}),
            ...(random(6) === 0 ? { "error.type": "tool_error" } : {}),
          },
        });
      });
      spans.push(...clients);
      for (let n = 0; n < random(4); n += 1) {
        const caller = CALLERS[random(3)] ?? null;
        const linkedTo = random(3) === 0 ? clients[random(clients.length || 1)] : undefined;
        spans.push(
          span(trace, id(cluster * 10 + 5 + n), at + 5 + n, {
            mcpServer: server,
            mcpRole: "provided",
            name: `tools/call ${tool}`,
            parentSpanId: linkedTo?.spanId ?? null,
            mcpSessionId: random(2) === 0 ? `session-${index % 7}` : null,
            ...(caller ? { agentKey: caller, agentSource: "sdk" as const } : {}),
            statusCode: random(4) === 0 ? 2 : 1,
            attributes: {
              "deployment.environment.name": environment,
              ...(random(2) === 0 ? { "service.version": `1.${index % 5}` } : {}),
              ...(random(3) === 0 ? { "gen_ai.tool.name": `${server}__${tool}` } : {}),
            },
          }),
        );
      }
    }
    return spans;
  }).flat();
}

/** The same numbers on every run. */
function generator(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

function span(
  traceId: string,
  spanId: string,
  at: number,
  overrides: Partial<NewOtelSpan>,
): NewOtelSpan {
  return {
    id: `00000000-0000-4000-8000-${spanId.slice(4)}`,
    projectId: PROJECT_ID,
    receivedAt: new Date(at + 100),
    traceId,
    spanId,
    parentSpanId: null,
    name: "agent",
    kind: 1,
    spanClass: "tool",
    startedAt: new Date(at),
    endedAt: new Date(at + 100),
    durationMs: 100 + (at % 37),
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
