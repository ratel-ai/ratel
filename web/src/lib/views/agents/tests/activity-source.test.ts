import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { type ConfigOverride, resolveConfig } from "@/config";
import { setClickHouseReadinessForTest } from "@/lib/platform/clickhouse/readiness-state";
import { type AgentActivityDeps, agentActivitySource } from "../activity-source";
import type { AgentWindow } from "../domain/types";
import type { AgentActivityRows, AgentActivitySource } from "../ports/store";

/**
 * RTL-17: the agents activity reads ClickHouse whenever the deployment can read it, and Postgres
 * without a ready ClickHouse or when the ClickHouse read fails.
 */

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const WINDOW: AgentWindow = {
  since: new Date("2026-11-10T00:00:00Z"),
  until: new Date("2026-11-12T00:00:00Z"),
};
const MERGES = new Map([["writer", "researcher"]]);

const ROWS: AgentActivityRows = {
  agents: [
    {
      key: "researcher",
      calls: 3,
      errors: 1,
      cost_usd: 0.0012,
      p95_ms: 880.004,
      first_seen_at: new Date("2026-11-10T01:00:00Z"),
      last_seen_at: new Date("2026-11-11T02:00:00Z"),
    },
  ],
  handoffs: [{ from_key: "supervisor", to_key: "researcher", count: 2 }],
  daily: [
    { key: "researcher", day: 0, count: 2 },
    { key: "researcher", day: 1, count: 1 },
  ],
  environments: ["prod"],
};

before(() => setClickHouseReadinessForTest(true));
after(() => setClickHouseReadinessForTest(false));

test("with ClickHouse ready, the activity reads ClickHouse, with the project's merges and no switch", async () => {
  const world = fakes();
  const source = agentActivitySource(world.postgres, world.deps());
  assert.deepEqual(await source(PROJECT_ID, WINDOW, MERGES), ROWS);
  assert.deepEqual(world.calls, [`clickhouse ${PROJECT_ID} writer>researcher`]);
});

test("without a ClickHouse URL or with its migrations not complete, the activity reads Postgres", async () => {
  for (const [clickhouse, migrated] of [
    [{}, true],
    [{ url: "http://ch:8123" }, false],
  ] as const) {
    setClickHouseReadinessForTest(migrated);
    try {
      const world = fakes();
      await agentActivitySource(world.postgres, world.deps(clickhouse))(PROJECT_ID, WINDOW, MERGES);
      assert.deepEqual(world.calls, [`postgres ${PROJECT_ID} writer>researcher`]);
    } finally {
      setClickHouseReadinessForTest(true);
    }
  }
});

test("a ClickHouse read that fails answers from Postgres, and says so", async () => {
  const world = fakes({ clickhouseFails: true });
  const source = agentActivitySource(world.postgres, world.deps());
  assert.deepEqual(await source(PROJECT_ID, WINDOW, MERGES), ROWS);
  assert.deepEqual(world.calls, [
    `clickhouse ${PROJECT_ID} writer>researcher`,
    `postgres ${PROJECT_ID} writer>researcher`,
  ]);
  assert.deepEqual(world.failures, ["clickhouse down"]);
});

// — Fakes ———————————————————————————————————————————————————————————————————

function fakes(options: { clickhouseFails?: boolean } = {}) {
  const calls: string[] = [];
  const failures: string[] = [];
  const reader =
    (name: string, rows: () => AgentActivityRows): AgentActivitySource =>
    async (projectId, _window, merges) => {
      calls.push(`${name} ${projectId} ${[...merges].map(([a, b]) => `${a}>${b}`).join(",")}`);
      return rows();
    };
  const clickhouse = reader("clickhouse", () => {
    if (options.clickhouseFails) throw new Error("clickhouse down");
    return ROWS;
  });
  return {
    calls,
    failures,
    postgres: reader("postgres", () => ROWS),
    deps(
      clickhouseSettings: { url?: string } = { url: "http://ch:8123" },
    ): Partial<AgentActivityDeps> {
      const config = resolveConfig({
        override: {
          telemetry: {
            clickhouse: { database: "ratel", requestTimeoutMs: 1000, ...clickhouseSettings },
          },
        } as ConfigOverride,
      });
      return {
        config,
        clickhouse: async () => clickhouse,
        failed: (error) => failures.push(error instanceof Error ? error.message : String(error)),
      };
    },
  };
}
