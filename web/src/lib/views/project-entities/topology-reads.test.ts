import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { ClickHouseClient } from "@clickhouse/client";
import { resolveConfig } from "@/config";
import { setClickHouseReadinessForTest } from "@/lib/platform/clickhouse/readiness-state";
import type { McpServerList } from "../mcp-servers/queries";
import type { AgentMcpCalls } from "./queries";
import { agentMcpCallsSource, mcpServersSource } from "./topology-reads";

/**
 * RTL-18: the MCP reads of the map choose their store as the agents activity does
 * (`agents/tests/activity-source.test.ts` tests the choice): a ClickHouse read that fails answers
 * from Postgres and names its read.
 */

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const WINDOW = { since: new Date("2026-11-10T00:00:00Z"), until: new Date("2026-11-11T00:00:00Z") };
const SERVERS: McpServerList = { servers: [], environments: ["prod", "staging"] };
const CALLS: AgentMcpCalls[] = [
  { agent: "a", server: "docs", calls: 2, errors: 1 },
  { agent: null, server: "docs", calls: 1, errors: 0 },
];

before(() => setClickHouseReadinessForTest(true));
after(() => setClickHouseReadinessForTest(false));

test("with ClickHouse ready, a ClickHouse client that fails answers from Postgres and names the read", async () => {
  const failed: string[] = [];
  const deps = failingClickHouse(failed);
  assert.deepEqual(await mcpServersSource(async () => SERVERS, deps)(PROJECT_ID, WINDOW), SERVERS);
  assert.deepEqual(
    await agentMcpCallsSource(async () => CALLS, deps)(PROJECT_ID, WINDOW, new Map()),
    CALLS,
  );
  assert.deepEqual(failed, ["mcp_servers: no ClickHouse", "agent_mcp_calls: no ClickHouse"]);
});

function failingClickHouse(failed: string[]) {
  return {
    config: resolveConfig({
      override: {
        telemetry: {
          clickhouse: { url: "http://ch:8123", database: "ratel", requestTimeoutMs: 1000 },
        },
      },
    }),
    client: async (): Promise<ClickHouseClient | null> => {
      throw new Error("no ClickHouse");
    },
    failed: (error: unknown, read: string) =>
      failed.push(`${read}: ${error instanceof Error ? error.message : String(error)}`),
  };
}
