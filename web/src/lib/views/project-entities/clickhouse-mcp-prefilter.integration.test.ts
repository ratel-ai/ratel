import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { ClickHouseClient } from "@clickhouse/client";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  type TestClickHouse,
} from "@/lib/platform/clickhouse/test-support";
import type { McpServerWindow } from "../mcp-servers/queries";
import { clickHouseAgentMcpCalls, clickHouseMcpServers, MCP_TRACES_FILTER } from "./clickhouse-mcp";
import { chTime } from "./clickhouse-read";

/**
 * The MCP reads of the Overview map read `spans FINAL` of the traces with an MCP span only
 * (`MCP_TRACES_FILTER`): a prefilter on the sorting key, so that ClickHouse skips the granules of
 * every other trace before the merge of `FINAL`. A differential test: on spans written straight to
 * ClickHouse, with duplicates, replaced and deleted rows, the reads give the rows of the same
 * queries without the prefilter. Against `TEST_CLICKHOUSE_URL`; without it, nothing runs here.
 */

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const QUIET_PROJECT_ID = "44444444-4444-4444-8444-444444444444";
const T0 = Date.parse("2026-11-10T00:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WINDOW = { since: new Date(T0), until: new Date(T0 + DAY) };
const SERVERS = ["docs", "search-mcp", "files"];
const AGENTS = ["a", "b", null];
const QUIET_SPANS = 200_000;

type Row = Record<string, unknown>;

const skip = CLICKHOUSE_SKIP;
let ch: TestClickHouse;

before(async () => {
  if (skip) return;
  ch = await createTestClickHouse();
  const { first, later } = seed(generator(23));
  // Separate inserts: separate parts, so that `FINAL` must merge the versions as it reads.
  await insert(first);
  await insert(later);
  await insert(first.slice(0, 40)); // Exact duplicates.
  // A project with no MCP span: many granules of spans with a large attributes map.
  await ch.client.command({
    query: `INSERT INTO spans (project_id, trace_id, span_id, id, name, started_at, ended_at,
        duration_ms, attributes, received_at, version)
      SELECT '${QUIET_PROJECT_ID}', lower(hex(cityHash64(intDiv(number, 10)))),
        lower(hex(cityHash64(number))), toString(number), 'llm',
        toDateTime64(${T0 / 1000} + number % 86400, 6, 'UTC'),
        toDateTime64(${T0 / 1000} + number % 86400 + 1, 6, 'UTC'), 1,
        map('payload', repeat('x', 200), 'deployment.environment', 'prod'),
        now64(6), 1
      FROM numbers(${QUIET_SPANS})`,
  });
});

after(async () => {
  if (skip) return;
  await ch.drop();
});

test("with the prefilter, the servers list is the same: duplicates, replaced and deleted rows, environments", {
  skip,
}, async () => {
  const windows: McpServerWindow[] = [
    WINDOW,
    { ...WINDOW, environment: "staging" },
    { since: new Date(T0 + 6 * HOUR), until: new Date(T0 + 13 * HOUR) },
  ];
  for (const window of windows) {
    const name = `${window.environment ?? "all"} ${window.since.toISOString()}`;
    const fast = await clickHouseMcpServers(ch.client)(PROJECT_ID, window);
    const reads = recorded(ch.client);
    const plain = await clickHouseMcpServers(reads.client)(PROJECT_ID, window);
    assert.ok(reads.stripped > 0, `${name}: the reads name the prefilter`);
    assert.ok(fast.servers.length >= SERVERS.length, name);
    assert.ok(fast.environments.length >= 2, name);
    assert.deepEqual(fast, plain, name);
  }
});

test("with the prefilter, the calls per agent and server are the same: parents' agents, merges, environments", {
  skip,
}, async () => {
  const cases: [string, McpServerWindow, Map<string, string>][] = [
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
    const fast = await clickHouseAgentMcpCalls(ch.client)(PROJECT_ID, window, merges);
    const reads = recorded(ch.client);
    const plain = await clickHouseAgentMcpCalls(reads.client)(PROJECT_ID, window, merges);
    assert.ok(reads.stripped > 0, `${name}: the reads name the prefilter`);
    assert.ok(fast.length > 3, name);
    assert.deepEqual(sorted(fast), sorted(plain), name);
  }
  const whole = await clickHouseAgentMcpCalls(ch.client)(PROJECT_ID, WINDOW, new Map());
  // The seed has what the rule decides on: unknown callers, and an agent read from a parent span.
  assert.ok(whole.some((row) => row.agent === null));
  assert.ok(whole.some((row) => row.agent === "parent-agent"));
  // A replaced row counts as its last version: the span that became an MCP call counts.
  assert.ok(whole.some((row) => row.server === "late-mcp"));
  assert.ok(!whole.some((row) => row.server === "gone-mcp"));
});

test("with no MCP span in the window, the reads skip the project's spans", { skip }, async () => {
  const reads = recorded(ch.client, { strip: false });
  const servers = await clickHouseMcpServers(reads.client)(QUIET_PROJECT_ID, WINDOW);
  const calls = await clickHouseAgentMcpCalls(reads.client)(QUIET_PROJECT_ID, WINDOW, new Map());
  assert.deepEqual(servers, { servers: [], environments: [] });
  assert.deepEqual(calls, []);
  const plain = recorded(ch.client);
  await clickHouseMcpServers(plain.client)(QUIET_PROJECT_ID, WINDOW);
  await clickHouseAgentMcpCalls(plain.client)(QUIET_PROJECT_ID, WINDOW, new Map());
  const fastRows = await readRowsOf(reads.queryIds);
  const plainRows = await readRowsOf(plain.queryIds);
  // Without the prefilter, `FINAL` reads every span of the window; with it, the MCP column only.
  assert.ok(plainRows.bytes > 20 * fastRows.bytes, JSON.stringify({ fastRows, plainRows }));
});

// — Helpers ——————————————————————————————————————————————————————————————————

/**
 * A client that runs each query with a query id it records, and without the prefilter unless
 * `strip` is false: the read as it was before the prefilter.
 */
function recorded(
  client: ClickHouseClient,
  { strip = true } = {},
): { client: ClickHouseClient; queryIds: string[]; stripped: number } {
  const state = { queryIds: [] as string[], stripped: 0 };
  const proxy = {
    query: (params: Parameters<ClickHouseClient["query"]>[0]) => {
      const queryId = randomUUID();
      state.queryIds.push(queryId);
      let query = params.query;
      if (strip && query.includes(MCP_TRACES_FILTER)) {
        state.stripped += 1;
        query = query.replaceAll(MCP_TRACES_FILTER, "");
      }
      return client.query({ ...params, query, query_id: queryId });
    },
  } as unknown as ClickHouseClient;
  return {
    client: proxy,
    queryIds: state.queryIds,
    get stripped() {
      return state.stripped;
    },
  };
}

/** The rows and bytes the queries read, from the query log. */
async function readRowsOf(queryIds: string[]): Promise<{ rows: number; bytes: number }> {
  await ch.client.command({ query: "SYSTEM FLUSH LOGS" });
  const result = await ch.client.query({
    query: `SELECT sum(read_rows) AS rows, sum(read_bytes) AS bytes FROM system.query_log
      WHERE type = 'QueryFinish' AND query_id IN {ids:Array(String)}`,
    query_params: { ids: queryIds },
    format: "JSONEachRow",
  });
  const [row] = (await result.json()) as { rows: string; bytes: string }[];
  return { rows: Number(row?.rows), bytes: Number(row?.bytes) };
}

async function insert(rows: Row[]): Promise<void> {
  await ch.client.insert({ table: "spans", values: rows, format: "JSONEachRow" });
}

function sorted<T extends { agent: string | null; server: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) =>
    `${a.server}|${a.agent ?? "~"}`.localeCompare(`${b.server}|${b.agent ?? "~"}`),
  );
}

// — Seed ————————————————————————————————————————————————————————————————————

/**
 * 240 traces. Most have MCP spans: client and server calls of one server, linked or not, callers
 * a, b or none, parent agent spans (some a day before the window), failures, tool names, two
 * environments, sessions and versions. Some have no MCP span. Some MCP calls sit just outside the
 * window. `later` holds the newer versions of some rows: an MCP span that is no longer one, a span
 * that became one, a changed environment and agent, and deleted rows. Another project's MCP spans
 * share the traces.
 */
function seed(random: (below: number) => number): { first: Row[]; later: Row[] } {
  const first: Row[] = [];
  const later: Row[] = [];
  for (let index = 0; index < 240; index += 1) {
    const trace = (index + 1).toString(16).padStart(32, "0");
    const id = (at: number) => (index * 100 + at + 1).toString(16).padStart(16, "0");
    const base = T0 + (index % 24) * HOUR + index * 7;
    const environment = index % 3 === 0 ? "staging" : "prod";
    // The parent agent span; a day before the window for some traces.
    const parentAt = index % 10 === 0 ? T0 - 12 * HOUR : base - 50;
    const parent = row(trace, id(99), parentAt, {
      agent_key: "parent-agent",
      attributes: { "deployment.environment": environment, payload: "p".repeat(64) },
    });
    first.push(parent);
    if (index % 6 === 5) continue; // A trace with no MCP span.
    const server = SERVERS[index % SERVERS.length] ?? "docs";
    // Some traces' MCP calls start at the window's edges.
    const at = index % 25 === 0 ? T0 + DAY : index % 25 === 1 ? T0 - 1 : base;
    const tool = `search-${random(2)}`;
    const clients = Array.from({ length: 1 + random(3) }, (_, n) => {
      const agent = AGENTS[random(3)] ?? null;
      return row(trace, id(n), at + n, {
        mcp_server: server,
        mcp_role: "consumed",
        name: random(2) === 0 ? `execute_tool ${tool}` : `MCP send tools/call ${tool}`,
        parent_span_id: agent === null && random(2) === 0 ? parent.span_id : null,
        agent_key: agent,
        caller_agent_key: agent ? "parent-agent" : null,
        status_code: random(4) === 0 ? 2 : 1,
        attributes: {
          "deployment.environment": environment,
          ...(random(3) === 0 ? { "gen_ai.tool.name": `mcp__${server}__${tool}` } : {}),
          ...(random(6) === 0 ? { "error.type": "tool_error" } : {}),
        },
      });
    });
    first.push(...clients);
    for (let n = 0; n < random(3); n += 1) {
      const agent = AGENTS[random(3)] ?? null;
      const linkedTo = random(2) === 0 ? clients[random(clients.length)] : undefined;
      first.push(
        row(trace, id(10 + n), at + 5 + n, {
          mcp_server: server,
          mcp_role: "provided",
          name: `tools/call ${tool}`,
          parent_span_id: linkedTo?.span_id ?? null,
          mcp_session_id: random(2) === 0 ? `session-${index % 7}` : null,
          agent_key: agent,
          status_code: random(4) === 0 ? 2 : 1,
          attributes: {
            "deployment.environment.name": environment,
            ...(random(2) === 0 ? { "service.version": `1.${index % 5}` } : {}),
          },
        }),
      );
    }
    // Newer versions of some rows.
    const client = clients[0] as Row;
    if (index % 7 === 0) later.push({ ...client, version: 2, is_deleted: 1 });
    else if (index % 7 === 1)
      later.push({ ...client, version: 2, mcp_server: "gone-mcp", agent_key: "b" });
    else if (index % 7 === 2) later.push({ ...client, version: 2, attributes: { env: "x" } });
    else if (index % 7 === 3)
      later.push({
        ...client,
        version: 2,
        attributes: { "deployment.environment": environment === "prod" ? "staging" : "prod" },
      });
    if (index % 7 === 1) later.push({ ...client, version: 3, mcp_server: null, mcp_role: null });
  }
  // Spans of traces with no MCP span that became MCP calls in a newer version.
  for (let index = 5; index < 240; index += 12) {
    const trace = (index + 1).toString(16).padStart(32, "0");
    const parentId = (index * 100 + 100).toString(16).padStart(16, "0");
    const base = T0 + (index % 24) * HOUR + index * 7;
    const span = row(trace, (index * 100 + 60).toString(16).padStart(16, "0"), base, {
      parent_span_id: parentId,
      attributes: { "deployment.environment": "prod" },
    });
    first.push(span);
    later.push({ ...span, version: 2, mcp_server: "late-mcp", mcp_role: "consumed" });
  }
  // Another project's MCP calls in the same traces: never read.
  first.push(
    ...first
      .slice(0, 300)
      .map((span) => ({ ...span, project_id: OTHER_PROJECT_ID, mcp_server: "other-mcp" })),
  );
  return { first, later };
}

function row(traceId: string, spanId: string, at: number, overrides: Row): Row {
  return {
    project_id: PROJECT_ID,
    trace_id: traceId,
    span_id: spanId,
    id: `${traceId}:${spanId}`,
    parent_span_id: null,
    name: "agent",
    kind: 1,
    span_class: "tool",
    started_at: chTime(new Date(at)),
    ended_at: chTime(new Date(at + 100)),
    duration_ms: 100 + (at % 37),
    status_code: 1,
    attributes: {},
    attributes_json: "{}",
    agent_key: null,
    caller_agent_key: null,
    mcp_server: null,
    mcp_role: null,
    mcp_session_id: null,
    received_at: chTime(new Date(at + 100)),
    version: 1,
    is_deleted: 0,
    ...overrides,
  };
}

/** The same numbers on every run. */
function generator(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}
