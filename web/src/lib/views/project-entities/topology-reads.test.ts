import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { ClickHouseClient } from "@clickhouse/client";
import { resolveConfig } from "@/config";
import { OSS_EDITION } from "@/lib/composition/ports";
import { setClickHouseReadinessForTest } from "@/lib/platform/clickhouse/readiness-state";
import type { McpServerList } from "../mcp-servers/queries";
import type { ShadowObservation } from "./clickhouse-switch";
import type { AgentMcpCalls } from "./queries";
import {
  agentMcpCallsSource,
  compareMcpCalls,
  compareMcpServers,
  mcpServersSource,
} from "./topology-reads";

/**
 * RTL-18: the MCP reads of the map follow the switch of the agents activity
 * (`agents/tests/activity-source.test.ts` tests its states): a ClickHouse read that fails answers
 * from Postgres and names its read, and the shadow mode compares as the map shows the rows.
 */

const SUBJECT = { organizationId: "org", projectId: "11111111-1111-4111-8111-111111111111" };
const WINDOW = { since: new Date("2026-11-10T00:00:00Z"), until: new Date("2026-11-11T00:00:00Z") };
const SERVERS: McpServerList = {
  servers: [server("docs", 3), server("files", 3)],
  environments: ["prod", "staging"],
};
const CALLS: AgentMcpCalls[] = [
  { agent: "a", server: "docs", calls: 2, errors: 1 },
  { agent: null, server: "docs", calls: 1, errors: 0 },
];

before(() => setClickHouseReadinessForTest(true));
after(() => setClickHouseReadinessForTest(false));

test("with the switch on, a ClickHouse client that fails answers from Postgres and names the read", async () => {
  const failed: string[] = [];
  const deps = switches({ agentsClickhouse: true }, failed);
  assert.deepEqual(
    await mcpServersSource(SUBJECT, async () => SERVERS, deps)(SUBJECT.projectId, WINDOW),
    SERVERS,
  );
  assert.deepEqual(
    await agentMcpCallsSource(SUBJECT, async () => CALLS, deps)(
      SUBJECT.projectId,
      WINDOW,
      new Map(),
    ),
    CALLS,
  );
  assert.deepEqual(failed, ["mcp_servers: no ClickHouse", "agent_mcp_calls: no ClickHouse"]);
});

test("shadow: a failed ClickHouse read of the other store is reported with its read, never thrown", async () => {
  const observed: ShadowObservation[] = [];
  const pending: Promise<unknown>[] = [];
  const deps = {
    ...switches({ agentsClickhouseShadow: true }, []),
    random: () => 0,
    shadow: (observation: ShadowObservation) => observed.push(observation),
    track: (work: Promise<unknown>) => pending.push(work),
  };
  await agentMcpCallsSource(SUBJECT, async () => CALLS, deps)(SUBJECT.projectId, WINDOW, new Map());
  await Promise.all(pending);
  assert.deepEqual(
    observed.map(({ read, outcome, answered, error }) => ({ read, outcome, answered, error })),
    [{ read: "agent_mcp_calls", outcome: "failed", answered: "postgres", error: "no ClickHouse" }],
  );
});

test("the comparisons ignore the order of ties and name the part that differs", () => {
  const reversed: McpServerList = {
    servers: [...SERVERS.servers].reverse(),
    environments: ["staging", "prod"],
  };
  assert.deepEqual(compareMcpServers(SERVERS, reversed), []);
  assert.deepEqual(compareMcpServers(SERVERS, { ...reversed, environments: ["prod"] }), [
    "environments",
  ]);
  assert.deepEqual(
    compareMcpServers(SERVERS, { ...SERVERS, servers: [server("docs", 4), server("files", 3)] }),
    ["servers"],
  );
  assert.deepEqual(compareMcpCalls(CALLS, [...CALLS].reverse()), []);
  assert.deepEqual(compareMcpCalls(CALLS, [{ ...requireRow(CALLS), errors: 0 }]), ["calls"]);
});

function switches(flags: Record<string, boolean>, failed: string[]) {
  const config = resolveConfig({
    override: {
      flags,
      telemetry: {
        clickhouse: { url: "http://ch:8123", database: "ratel", requestTimeoutMs: 1000 },
      },
    },
  });
  return {
    config,
    flags: { config, edition: OSS_EDITION, port: undefined, decisions: undefined },
    client: async (): Promise<ClickHouseClient | null> => {
      throw new Error("no ClickHouse");
    },
    failed: (error: unknown, read: string) =>
      failed.push(`${read}: ${error instanceof Error ? error.message : String(error)}`),
  };
}

function server(key: string, calls: number): McpServerList["servers"][number] {
  return {
    key,
    role: "consumed",
    displayName: key,
    version: null,
    calls,
    errors: 0,
    errorRate: 0,
    p95Ms: 12.5,
    sessions: 1,
    firstSeenAt: new Date("2026-11-10T01:00:00Z"),
    lastSeenAt: new Date("2026-11-10T02:00:00Z"),
  };
}

function requireRow(rows: AgentMcpCalls[]): AgentMcpCalls {
  const [row] = rows;
  assert.ok(row);
  return row;
}
