import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { type ConfigOverride, resolveConfig } from "@/config";
import { OSS_EDITION } from "@/lib/composition/ports";
import { setClickHouseReadinessForTest } from "@/lib/platform/clickhouse/readiness-state";
import {
  type AgentActivityDeps,
  type AgentActivityShadowObservation,
  agentActivitySource,
  compareActivity,
} from "../activity-source";
import type { AgentWindow } from "../domain/types";
import type { AgentActivityRows, AgentActivitySource } from "../ports/store";

/**
 * RTL-17: the switch `agentsClickhouse` chooses the store of the agents activity, in both states;
 * without a ready ClickHouse it reads Postgres; the shadow mode reads a sample from the other store
 * too and reports a difference, and never changes the answer.
 */

const SUBJECT = { organizationId: "org", projectId: "11111111-1111-4111-8111-111111111111" };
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

test("off, the activity reads Postgres; on, ClickHouse; each with the project's merges", async () => {
  for (const [flags, store] of [
    [{}, "postgres"],
    [{ agentsClickhouse: true }, "clickhouse"],
  ] as const) {
    const world = fakes();
    const source = agentActivitySource(SUBJECT, world.postgres, world.deps({ flags }));
    assert.deepEqual(await source(SUBJECT.projectId, WINDOW, MERGES), ROWS);
    assert.deepEqual(world.calls, [`${store} ${SUBJECT.projectId} writer>researcher`]);
  }
});

test("without a ClickHouse URL or with its migrations not complete, the switch on reads Postgres", async () => {
  for (const [clickhouse, migrated] of [
    [{}, true],
    [{ url: "http://ch:8123" }, false],
  ] as const) {
    setClickHouseReadinessForTest(migrated);
    try {
      const world = fakes();
      const source = agentActivitySource(
        SUBJECT,
        world.postgres,
        world.deps({ flags: { agentsClickhouse: true, agentsClickhouseShadow: true } }, clickhouse),
      );
      await source(SUBJECT.projectId, WINDOW, MERGES);
      assert.deepEqual(world.calls, [`postgres ${SUBJECT.projectId} writer>researcher`]);
      assert.deepEqual(world.observed, []);
    } finally {
      setClickHouseReadinessForTest(true);
    }
  }
});

test("a ClickHouse read that fails answers from Postgres, and says so", async () => {
  const world = fakes({ clickhouseFails: true });
  const source = agentActivitySource(
    SUBJECT,
    world.postgres,
    world.deps({ flags: { agentsClickhouse: true } }),
  );
  assert.deepEqual(await source(SUBJECT.projectId, WINDOW, MERGES), ROWS);
  assert.deepEqual(world.calls, [
    `clickhouse ${SUBJECT.projectId} writer>researcher`,
    `postgres ${SUBJECT.projectId} writer>researcher`,
  ]);
  assert.deepEqual(world.failures, ["clickhouse down"]);
});

test("shadow: a sampled read also reads the other store and reports a match or a difference; the answer stays", async () => {
  for (const [flags, answered, other] of [
    [{ agentsClickhouseShadow: true }, "postgres", "clickhouse"],
    [{ agentsClickhouse: true, agentsClickhouseShadow: true }, "clickhouse", "shadow-postgres"],
  ] as const) {
    const same = fakes();
    const rows = await agentActivitySource(SUBJECT, same.postgres, same.deps({ flags }))(
      SUBJECT.projectId,
      WINDOW,
      MERGES,
    );
    assert.deepEqual(rows, ROWS);
    await same.settled();
    assert.deepEqual(
      same.calls.map((call) => call.split(" ")[0]),
      [answered, other],
    );
    assert.deepEqual(
      same.observed.map(({ outcome, answered, differences }) => ({
        outcome,
        answered,
        differences,
      })),
      [{ outcome: "same", answered, differences: [] }],
    );

    const differ = fakes({ clickhouseRows: { ...ROWS, environments: ["prod", "staging"] } });
    await agentActivitySource(SUBJECT, differ.postgres, differ.deps({ flags }))(
      SUBJECT.projectId,
      WINDOW,
      MERGES,
    );
    await differ.settled();
    assert.deepEqual(
      differ.observed.map(({ outcome, differences }) => ({ outcome, differences })),
      [{ outcome: "different", differences: ["environments"] }],
    );
  }
});

test("shadow: an unsampled read reads one store, and a failed shadow read is reported, never thrown", async () => {
  const unsampled = fakes();
  await agentActivitySource(
    SUBJECT,
    unsampled.postgres,
    unsampled.deps({ flags: { agentsClickhouseShadow: true } }, undefined, 0.99),
  )(SUBJECT.projectId, WINDOW, MERGES);
  await unsampled.settled();
  assert.equal(unsampled.calls.length, 1);
  assert.deepEqual(unsampled.observed, []);

  const failing = fakes({ clickhouseFails: true });
  const rows = await agentActivitySource(
    SUBJECT,
    failing.postgres,
    failing.deps({ flags: { agentsClickhouseShadow: true } }),
  )(SUBJECT.projectId, WINDOW, MERGES);
  assert.deepEqual(rows, ROWS);
  await failing.settled();
  assert.deepEqual(
    failing.observed.map(({ outcome, error }) => ({ outcome, error })),
    [{ outcome: "failed", error: "clickhouse down" }],
  );
});

test("the comparison rounds as the page does and ignores the order of ties", () => {
  const reordered: AgentActivityRows = {
    agents: [
      { ...requireAgent(ROWS), key: "a", calls: 1, cost_usd: "0.0012000001", p95_ms: 880.0041 },
      { ...requireAgent(ROWS), key: "b", calls: 1 },
    ],
    handoffs: [
      { from_key: "x", to_key: "y", count: 1 },
      { from_key: "a", to_key: "b", count: "1" },
    ],
    daily: [
      { key: "b", day: "1", count: 1 },
      { key: "a", day: 0, count: "2" },
      // A day of an agent not in the list: the page never draws it.
      { key: "c", day: 0, count: 5 },
    ],
    environments: ["staging", "prod"],
  };
  const sorted: AgentActivityRows = {
    agents: [
      { ...requireAgent(ROWS), key: "b", calls: "1" },
      { ...requireAgent(ROWS), key: "a", calls: 1, cost_usd: 0.0012, p95_ms: "880.004" },
    ],
    handoffs: [
      { from_key: "a", to_key: "b", count: 1 },
      { from_key: "x", to_key: "y", count: 1 },
    ],
    daily: [
      { key: "a", day: 0, count: 2 },
      { key: "b", day: 1, count: 1 },
    ],
    environments: ["prod", "staging"],
  };
  assert.deepEqual(compareActivity(reordered, sorted), []);
  assert.deepEqual(compareActivity(reordered, { ...sorted, handoffs: [], daily: [], agents: [] }), [
    "agents",
    "handoffs",
    "daily",
  ]);
});

// — Fakes ———————————————————————————————————————————————————————————————————

function fakes(options: { clickhouseFails?: boolean; clickhouseRows?: AgentActivityRows } = {}) {
  const calls: string[] = [];
  const observed: AgentActivityShadowObservation[] = [];
  const failures: string[] = [];
  const pending: Promise<unknown>[] = [];
  const reader =
    (name: string, rows: () => AgentActivityRows): AgentActivitySource =>
    async (projectId, _window, merges) => {
      calls.push(`${name} ${projectId} ${[...merges].map(([a, b]) => `${a}>${b}`).join(",")}`);
      return rows();
    };
  const clickhouse = reader("clickhouse", () => {
    if (options.clickhouseFails) throw new Error("clickhouse down");
    return options.clickhouseRows ?? ROWS;
  });
  return {
    calls,
    observed,
    failures,
    postgres: reader("postgres", () => ROWS),
    async settled() {
      await Promise.all(pending);
    },
    deps(
      override: ConfigOverride,
      clickhouseSettings: { url?: string } = { url: "http://ch:8123" },
      sample = 0,
    ): Partial<AgentActivityDeps> {
      const config = resolveConfig({
        override: {
          ...override,
          telemetry: {
            clickhouse: { database: "ratel", requestTimeoutMs: 1000, ...clickhouseSettings },
          },
        } as ConfigOverride,
      });
      return {
        config,
        flags: { config, edition: OSS_EDITION, port: undefined, decisions: undefined },
        clickhouse: async () => clickhouse,
        shadowPostgres: reader("shadow-postgres", () => ROWS),
        random: () => sample,
        shadow: (observation) => observed.push(observation),
        failed: (error) => failures.push(error instanceof Error ? error.message : String(error)),
        track: (work) => pending.push(work),
      };
    },
  };
}

function requireAgent(rows: AgentActivityRows) {
  const [agent] = rows.agents;
  assert.ok(agent);
  return agent;
}
