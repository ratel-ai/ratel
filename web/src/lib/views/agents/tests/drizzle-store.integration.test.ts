import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { TraceSummaryRow } from "@/lib/synthesis/traces/clickhouse-write";
import {
  createDrizzleAgentOverrideStore,
  createDrizzleAgentStore,
} from "../adapters/drizzle-store";
import type { AgentWindow } from "../domain/types";

/**
 * RC-775: the Agents page reads the spans by `agent_key` and `caller_agent_key` (RC-772), from
 * ClickHouse; the overrides are in Postgres. Seeded, in one project:
 * - trace 1 (prod): `supervisor` runs 0..1000 ms and spends $0.01; it invokes
 *   `researcher` (100..600 ms), which calls tool `search` twice and the MCP
 *   server `docs-mcp` once.
 * - trace 2 (staging): `supervisor` runs 0..2000 ms and spends $0.02; it
 *   invokes `researcher` (one failed `search`) and `writer`.
 * Outside the reads: a trace before the window and another project's span.
 *
 * The test process's ClickHouse is shared by the tests of this file, so each `seeded()` takes new
 * project ids: a test never reads another test's spans.
 */

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
let run = 0;
const projectId = (prefix: string) =>
  `${prefix}-${prefix.slice(0, 4)}-4${prefix.slice(0, 3)}-8${prefix.slice(0, 3)}-${String(run).padStart(12, "0")}`;
let PROJECT_ID = "";
let OTHER_PROJECT_ID = "";
let SERVICE_ONLY_PROJECT_ID = "";
let ONE_NAMED_PROJECT_ID = "";
let TWO_SERVICES_PROJECT_ID = "";

/** New project ids for the next test. */
function nextProjects(): void {
  run += 1;
  PROJECT_ID = projectId("11111111");
  OTHER_PROJECT_ID = projectId("33333333");
  SERVICE_ONLY_PROJECT_ID = projectId("44444444");
  ONE_NAMED_PROJECT_ID = projectId("55555555");
  TWO_SERVICES_PROJECT_ID = projectId("66666666");
}
const T0 = Date.parse("2026-11-10T09:00:00.000Z");
const WINDOW: AgentWindow = { since: new Date(T0 - 3_600_000), until: new Date(T0 + 3_600_000) };

type TestDb = Parameters<typeof createDrizzleAgentStore>[0] &
  Parameters<typeof createDrizzleAgentOverrideStore>[0] &
  NonNullable<Parameters<typeof insertOtelSpans>[2]>;

test("the list has one row per agent with runs, errors, cost, p95 and first and last seen", async () => {
  const { client, db } = await seeded();
  try {
    const { agents, environments } = await createDrizzleAgentStore(db).listAgents(
      PROJECT_ID,
      WINDOW,
    );
    assert.deepEqual(agents, [
      {
        key: "researcher",
        displayName: "researcher",
        hidden: false,
        mergedKeys: [],
        calls: 2,
        errors: 1,
        errorRate: 0.5,
        costUsd: 0.004,
        p95Ms: 880,
        firstSeenAt: new Date(T0 + 100),
        lastSeenAt: new Date(T0 + 10_400),
      },
      {
        key: "supervisor",
        displayName: "supervisor",
        hidden: false,
        mergedKeys: [],
        calls: 2,
        errors: 0,
        errorRate: 0,
        costUsd: 0.03,
        p95Ms: 1950,
        firstSeenAt: new Date(T0),
        lastSeenAt: new Date(T0 + 10_010),
      },
      {
        key: "writer",
        displayName: "writer",
        hidden: false,
        mergedKeys: [],
        calls: 1,
        errors: 0,
        errorRate: 0,
        costUsd: 0,
        p95Ms: 300,
        firstSeenAt: new Date(T0 + 11_000),
        lastSeenAt: new Date(T0 + 11_000),
      },
    ]);
    assert.deepEqual(environments, ["prod", "staging"]);
  } finally {
    await client.close();
  }
});

test("the environment filter narrows the list and the detail to that environment's traces, and the environments stay all of them", async () => {
  const { client, db } = await seeded();
  try {
    const store = createDrizzleAgentStore(db);
    const staging = { ...WINDOW, environment: "staging" };
    const { agents, environments } = await store.listAgents(PROJECT_ID, staging);
    assert.deepEqual(
      agents.map(({ key, calls, errors }) => ({ key, calls, errors })),
      [
        { key: "researcher", calls: 1, errors: 1 },
        { key: "supervisor", calls: 1, errors: 0 },
        { key: "writer", calls: 1, errors: 0 },
      ],
    );
    assert.deepEqual(environments, ["prod", "staging"]);
    const detail = await store.getAgent(PROJECT_ID, "researcher", staging);
    assert.deepEqual(
      detail?.tools.map(({ tool, calls }) => ({ tool, calls })),
      [{ tool: "search", calls: 1 }],
    );
    assert.deepEqual(detail?.mcpServers, []);
    assert.deepEqual(await store.listHandoffs(PROJECT_ID, { ...WINDOW, environment: "prod" }), [
      {
        from: "supervisor",
        to: "researcher",
        fromName: "supervisor",
        toName: "researcher",
        count: 1,
      },
    ]);
  } finally {
    await client.close();
  }
});

test("the detail has the agent's tools, the MCP servers it calls, and its handoffs both ways", async () => {
  const { client, db } = await seeded();
  try {
    const store = createDrizzleAgentStore(db);
    const researcher = await store.getAgent(PROJECT_ID, "researcher", WINDOW);
    assert.ok(researcher);
    assert.equal(researcher.agent.key, "researcher");
    assert.deepEqual(researcher.tools, [
      { tool: "search", calls: 3, errors: 1, errorRate: 1 / 3, p95Ms: 49 },
    ]);
    assert.deepEqual(researcher.mcpServers, [{ server: "docs-mcp", calls: 1, errors: 0 }]);
    assert.deepEqual(researcher.callers, [
      {
        from: "supervisor",
        to: "researcher",
        fromName: "supervisor",
        toName: "researcher",
        count: 2,
      },
    ]);
    assert.deepEqual(researcher.callees, []);

    const supervisor = await store.getAgent(PROJECT_ID, "supervisor", WINDOW);
    assert.deepEqual(supervisor?.callers, []);
    assert.deepEqual(supervisor?.callees, [
      {
        from: "supervisor",
        to: "researcher",
        fromName: "supervisor",
        toName: "researcher",
        count: 2,
      },
      { from: "supervisor", to: "writer", fromName: "supervisor", toName: "writer", count: 1 },
    ]);
    assert.equal(await store.getAgent(PROJECT_ID, "nobody", WINDOW), null);
  } finally {
    await client.close();
  }
});

test("the handoffs are one edge per caller and callee, counted by invoke_agent spans, else by traces", async () => {
  const { client, db } = await seeded();
  try {
    // A handoff named only by attributes: no invoke_agent span, so it counts traces.
    await insertOtelSpans(
      PROJECT_ID,
      [
        span(60, {
          at: 20_000,
          traceId: traceId(9),
          agentKey: "writer",
          callerAgentKey: "researcher",
        }),
      ],
      db,
    );
    assert.deepEqual(await createDrizzleAgentStore(db).listHandoffs(PROJECT_ID, WINDOW), [
      {
        from: "supervisor",
        to: "researcher",
        fromName: "supervisor",
        toName: "researcher",
        count: 2,
      },
      { from: "researcher", to: "writer", fromName: "researcher", toName: "writer", count: 1 },
      { from: "supervisor", to: "writer", fromName: "supervisor", toName: "writer", count: 1 },
    ]);
  } finally {
    await client.close();
  }
});

test("navigation: a project with 2+ agent keys or 1 named key has agents; one whose only agent is its service.name has none", async () => {
  const { client, db } = await seeded();
  try {
    await insertOtelSpans(
      SERVICE_ONLY_PROJECT_ID,
      [
        span(70, {
          at: 0,
          projectId: SERVICE_ONLY_PROJECT_ID,
          serviceName: "pm-service",
          agentKey: "pm-service",
          agentSource: "heuristic",
        }),
      ],
      db,
    );
    await insertOtelSpans(
      ONE_NAMED_PROJECT_ID,
      [
        span(71, {
          at: 0,
          projectId: ONE_NAMED_PROJECT_ID,
          serviceName: "pm-service",
          agentKey: "planner",
          agentSource: "semconv",
        }),
      ],
      db,
    );
    await insertOtelSpans(
      TWO_SERVICES_PROJECT_ID,
      [
        span(72, {
          at: 0,
          projectId: TWO_SERVICES_PROJECT_ID,
          serviceName: "a-service",
          agentKey: "a-service",
          agentSource: "heuristic",
        }),
        span(73, {
          at: 0,
          projectId: TWO_SERVICES_PROJECT_ID,
          serviceName: "b-service",
          agentKey: "b-service",
          agentSource: "heuristic",
        }),
      ],
      db,
    );
    const store = createDrizzleAgentStore(db);
    const all = [
      PROJECT_ID,
      OTHER_PROJECT_ID,
      SERVICE_ONLY_PROJECT_ID,
      ONE_NAMED_PROJECT_ID,
      TWO_SERVICES_PROJECT_ID,
    ];
    const now = new Date(T0 + 86_400_000);
    assert.deepEqual(
      (await store.projectsWithAgents(all, now)).sort(),
      [PROJECT_ID, ONE_NAMED_PROJECT_ID, TWO_SERVICES_PROJECT_ID].sort(),
    );
    assert.deepEqual(
      await store.projectsWithAgents(all, new Date(T0 + 40 * 86_400_000)),
      [],
      "older than the window",
    );
    assert.deepEqual(await store.projectsWithAgents([], now), []);
  } finally {
    await client.close();
  }
});

// — Overrides (RC-776) ——————————————————————————————————————————————————————

test("merge sums both keys' history under the target, in the list, the detail and the handoffs; undo restores both", async () => {
  const { client, db } = await seeded();
  try {
    const store = createDrizzleAgentStore(db);
    const overrides = createDrizzleAgentOverrideStore(db);
    assert.deepEqual(
      await overrides.changeOverride(
        PROJECT_ID,
        { agentKey: "writer", mergedInto: "researcher" },
        "user_1",
      ),
      {
        ok: true,
        override: {
          agentKey: "writer",
          displayName: null,
          hidden: false,
          mergedInto: "researcher",
        },
      },
    );

    const { agents } = await store.listAgents(PROJECT_ID, WINDOW);
    assert.deepEqual(
      agents.map(({ key, calls, errors, costUsd, p95Ms, mergedKeys, firstSeenAt, lastSeenAt }) => ({
        key,
        calls,
        errors,
        costUsd,
        p95Ms,
        mergedKeys,
        firstSeenAt,
        lastSeenAt,
      })),
      [
        // Trace 2's researcher and writer spans are one run, 10.1 s to 11.3 s.
        {
          key: "researcher",
          calls: 2,
          errors: 1,
          costUsd: 0.004,
          p95Ms: 1165,
          mergedKeys: ["writer"],
          firstSeenAt: new Date(T0 + 100),
          lastSeenAt: new Date(T0 + 11_000),
        },
        {
          key: "supervisor",
          calls: 2,
          errors: 0,
          costUsd: 0.03,
          p95Ms: 1950,
          mergedKeys: [],
          firstSeenAt: new Date(T0),
          lastSeenAt: new Date(T0 + 10_010),
        },
      ],
    );
    assert.deepEqual(await store.listHandoffs(PROJECT_ID, WINDOW), [
      {
        from: "supervisor",
        to: "researcher",
        fromName: "supervisor",
        toName: "researcher",
        count: 3,
      },
    ]);
    const merged = await store.getAgent(PROJECT_ID, "writer", WINDOW);
    assert.equal(merged?.agent.key, "researcher", "a merged key reads as its target");
    assert.deepEqual(
      merged?.callers.map(({ from, count }) => ({ from, count })),
      [{ from: "supervisor", count: 3 }],
    );

    const [stored] = await chRows<{ n: number }>(
      await telemetryReadClient(),
      ch`SELECT toUInt32(count()) AS n FROM spans FINAL
        WHERE project_id = ${PROJECT_ID} AND agent_key = 'writer'`,
    );
    assert.equal(Number(stored?.n), 1, "stored spans are not rewritten");

    await overrides.changeOverride(PROJECT_ID, { agentKey: "writer", mergedInto: null }, "user_1");
    assert.deepEqual(
      (await store.listAgents(PROJECT_ID, WINDOW)).agents.map(({ key, calls }) => ({ key, calls })),
      [
        { key: "researcher", calls: 2 },
        { key: "supervisor", calls: 2 },
        { key: "writer", calls: 1 },
      ],
    );
    assert.deepEqual(
      await store.listOverrides(PROJECT_ID),
      [],
      "an override that changes nothing is deleted",
    );
  } finally {
    await client.close();
  }
});

test("rename shows the name on the list, the detail and both ends of a handoff", async () => {
  const { client, db } = await seeded();
  try {
    const store = createDrizzleAgentStore(db);
    await createDrizzleAgentOverrideStore(db).changeOverride(
      PROJECT_ID,
      { agentKey: "researcher", displayName: "Research agent" },
      "user_1",
    );
    assert.equal(
      (await store.listAgents(PROJECT_ID, WINDOW)).agents[0]?.displayName,
      "Research agent",
    );
    assert.equal(
      (await store.getAgent(PROJECT_ID, "researcher", WINDOW))?.agent.displayName,
      "Research agent",
    );
    assert.equal((await store.listHandoffs(PROJECT_ID, WINDOW))[0]?.toName, "Research agent");
  } finally {
    await client.close();
  }
});

test("hide removes the agent from the list and the graph, and show hidden brings it back", async () => {
  const { client, db } = await seeded();
  try {
    const store = createDrizzleAgentStore(db);
    await createDrizzleAgentOverrideStore(db).changeOverride(
      PROJECT_ID,
      { agentKey: "supervisor", hidden: true },
      "user_1",
    );
    assert.deepEqual(
      (await store.listAgents(PROJECT_ID, WINDOW)).agents.map((row) => row.key),
      ["researcher", "writer"],
    );
    assert.deepEqual(await store.listHandoffs(PROJECT_ID, WINDOW), []);
    const all = await store.listAgents(PROJECT_ID, WINDOW, { showHidden: true });
    assert.deepEqual(
      all.agents.map(({ key, hidden }) => ({ key, hidden })),
      [
        { key: "researcher", hidden: false },
        { key: "supervisor", hidden: true },
        { key: "writer", hidden: false },
      ],
    );
    assert.equal((await store.listHandoffs(PROJECT_ID, WINDOW, { showHidden: true })).length, 2);
  } finally {
    await client.close();
  }
});

test("a merge chain or cycle is rejected and writes nothing", async () => {
  const { client, db } = await seeded();
  try {
    const overrides = createDrizzleAgentOverrideStore(db);
    await overrides.changeOverride(
      PROJECT_ID,
      { agentKey: "writer", mergedInto: "researcher" },
      "user_1",
    );
    assert.deepEqual(
      await overrides.changeOverride(
        PROJECT_ID,
        { agentKey: "supervisor", mergedInto: "writer" },
        "user_1",
      ),
      { ok: false, reason: "merge_target_is_merged" },
    );
    assert.deepEqual(
      await overrides.changeOverride(
        PROJECT_ID,
        { agentKey: "researcher", mergedInto: "supervisor" },
        "user_1",
      ),
      { ok: false, reason: "agent_is_merge_target" },
    );
    assert.deepEqual(
      await overrides.changeOverride(
        PROJECT_ID,
        { agentKey: "researcher", mergedInto: "writer" },
        "user_1",
      ),
      { ok: false, reason: "merge_target_is_merged" },
    );
    assert.deepEqual(
      (await createDrizzleAgentStore(db).listOverrides(PROJECT_ID)).map(
        ({ agentKey, mergedInto }) => [agentKey, mergedInto],
      ),
      [["writer", "researcher"]],
    );
  } finally {
    await client.close();
  }
});

// — One read for the list, the handoffs and the runs per day —————————————————

test("the activity read gives the same figures as a direct count over every span", async () => {
  const { client, db } = await seeded();
  try {
    await insertOtelSpans(PROJECT_ID, variedSpans(), db);
    // The varied traces' summaries: the environment by the trace id's last character.
    const firstStart = new Map<string, Date>();
    for (const row of variedSpans()) {
      const at = firstStart.get(row.traceId);
      if (!at || row.startedAt < at) firstStart.set(row.traceId, row.startedAt);
    }
    await seedTraceSummaries(
      [...firstStart].map(([trace, startedAt]) =>
        summary(trace, startedAt, ["0", "3", "7"].includes(trace.slice(-1)) ? "staging" : "prod"),
      ),
    );
    const store = createDrizzleAgentStore(db);
    const overrides = createDrizzleAgentOverrideStore(db);
    const windows: AgentWindow[] = [
      VARIED_WINDOW,
      { ...VARIED_WINDOW, environment: "staging" },
      { ...VARIED_WINDOW, since: new Date(T0 + 86_400_000) },
    ];
    const check = async (merges: [string, string][], label: string) => {
      for (const window of windows) {
        const activity = await store.readActivity(PROJECT_ID, window, { showHidden: true });
        const expected = directCount(window, merges);
        const name = `${label}, ${window.environment ?? "every environment"}`;
        assert.ok(expected.some((row) => row.errors > 0 && row.errors < row.calls));
        assert.deepEqual(
          activity.agents.map(
            ({ key, calls, errors, costUsd, p95Ms, firstSeenAt, lastSeenAt }) => ({
              key,
              calls,
              errors,
              costUsd,
              p95Ms,
              firstSeenAt: firstSeenAt.getTime(),
              lastSeenAt: lastSeenAt.getTime(),
              daily: activity.dailyRuns.get(key),
            }),
          ),
          expected,
          name,
        );
        assert.deepEqual(
          activity.handoffs,
          await store.listHandoffs(PROJECT_ID, window, { showHidden: true }),
          name,
        );
        const { agents, environments } = await store.listAgents(PROJECT_ID, window, {
          showHidden: true,
        });
        assert.deepEqual(activity.agents, agents, name);
        assert.deepEqual(activity.environments, environments, name);
      }
    };
    await check([], "no override");
    await overrides.changeOverride(
      PROJECT_ID,
      { agentKey: "writer", mergedInto: "researcher" },
      "user_1",
    );
    await overrides.changeOverride(PROJECT_ID, { agentKey: "supervisor", hidden: true }, "user_1");
    await check([["writer", "researcher"]], "writer merged into researcher");
    const shown = await store.readActivity(PROJECT_ID, VARIED_WINDOW);
    assert.equal(
      shown.agents.some((row) => row.key === "supervisor"),
      false,
      "a hidden agent is not listed",
    );
    assert.deepEqual(shown.handoffs, await store.listHandoffs(PROJECT_ID, VARIED_WINDOW));
  } finally {
    await client.close();
  }
});

const VARIED_WINDOW: AgentWindow = {
  since: new Date(T0 - 3_600_000),
  until: new Date(T0 + 3 * 86_400_000),
};

/** 60 traces over three days: failures by status, by `error.type` only and by both, nested callers, no agent. */
function variedSpans(): NewOtelSpan[] {
  const agents = ["supervisor", "researcher", "writer", "planner"];
  return Array.from({ length: 600 }, (_, index) => {
    const agent = (index * 7 + Math.floor(index / 10)) % 5;
    return span(5_000 + index, {
      at: ((index * 37) % 72) * 3_600_000 + index * 11,
      traceId: traceId(5_000 + (index % 60)),
      durationMs: 50 + ((index * 131) % 4_000),
      agentKey: agents[agent] ?? null,
      callerAgentKey: index % 3 === 0 ? null : (agents[(agent + 1 + (index % 2)) % 4] ?? null),
      operationName: index % 4 === 0 ? "invoke_agent" : null,
      costUsd: index % 2 === 0 ? String((index % 17) / 1_000_000) : null,
      statusCode: index % 41 === 0 ? 2 : 1,
      attributes: index % 29 === 0 ? { "error.type": "timeout" } : { note: "x".repeat(50) },
    });
  });
}

/** The environment of each seeded trace, as the summaries say. */
function environmentOf(trace: string): string {
  if (trace === traceId(1)) return "prod";
  if (trace === traceId(2)) return "staging";
  if (trace === traceId(3)) return "dev";
  return ["0", "3", "7"].includes(trace.slice(-1)) ? "staging" : "prod";
}

/** `percentile_cont`: the linear interpolation between the two nearest ranks. */
function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const at = p * (sorted.length - 1);
  const low = Math.floor(at);
  const high = Math.ceil(at);
  return (
    (sorted[low] as number) + ((sorted[high] as number) - (sorted[low] as number)) * (at - low)
  );
}

/** The list's definition, counted plainly over every seeded span, its attributes included. */
function directCount(window: AgentWindow, merges: [string, string][]) {
  const merged = new Map(merges);
  const runs = new Map<
    string,
    { key: string; failed: boolean; cost: number; first: number; last: number; end: number }
  >();
  for (const row of [...baseSpans(), ...variedSpans()]) {
    if (!row.agentKey) continue;
    if (row.startedAt < window.since || row.startedAt >= window.until) continue;
    if (window.environment && environmentOf(row.traceId) !== window.environment) continue;
    const key = merged.get(row.agentKey) ?? row.agentKey;
    const id = `${key}|${row.traceId}`;
    const start = row.startedAt.getTime();
    const end = row.endedAt.getTime();
    const failed = row.statusCode === 2 || Object.hasOwn(row.attributes as object, "error.type");
    const prev = runs.get(id);
    runs.set(id, {
      key,
      failed: (prev?.failed ?? false) || failed,
      cost: (prev?.cost ?? 0) + Number(row.costUsd ?? 0),
      first: Math.min(prev?.first ?? start, start),
      last: Math.max(prev?.last ?? start, start),
      end: Math.max(prev?.end ?? end, end),
    });
  }
  const days = Math.ceil((window.until.getTime() - window.since.getTime()) / 86_400_000);
  const byKey = new Map<string, (typeof runs extends Map<string, infer R> ? R : never)[]>();
  for (const r of runs.values()) byKey.set(r.key, [...(byKey.get(r.key) ?? []), r]);
  return [...byKey]
    .map(([key, list]) => ({
      key,
      calls: list.length,
      errors: list.filter((r) => r.failed).length,
      costUsd: Math.round(list.reduce((n, r) => n + r.cost, 0) * 1_000_000) / 1_000_000,
      p95Ms:
        Math.round(
          percentile(
            list.map((r) => r.end - r.first),
            0.95,
          ) * 100,
        ) / 100,
      firstSeenAt: Math.min(...list.map((r) => r.first)),
      lastSeenAt: Math.max(...list.map((r) => r.last)),
      daily: Array.from(
        { length: days },
        (_, day) =>
          list.filter((r) => Math.floor((r.first - window.since.getTime()) / 86_400_000) === day)
            .length,
      ),
    }))
    .sort((a, b) => b.calls - a.calls || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

test("a run that starts at an invoke_workflow span makes a workflow; a nested workflow step does not", async () => {
  const { client, db } = await seeded();
  try {
    await insertOtelSpans(
      PROJECT_ID,
      [
        span(900, { at: 300, agentKey: "pipeline", operationName: "invoke_workflow" }),
        span(901, { at: 400, agentKey: "pipeline", operationName: "chat" }),
        span(902, { at: 500, agentKey: "researcher", operationName: "invoke_agent" }),
        {
          ...span(903, { at: 510, agentKey: "researcher", operationName: "invoke_workflow" }),
          traceId: traceId(100 + 902),
          parentSpanId: spanId(902),
        },
      ],
      db,
    );
    const activity = await createDrizzleAgentStore(db).readActivity(PROJECT_ID, WINDOW);
    assert.deepEqual(
      activity.agents.filter((a) => a.workflow).map((a) => a.key),
      ["pipeline"],
    );
    assert.ok(activity.agents.some((a) => a.key === "researcher" && !a.workflow));
  } finally {
    await client.close();
  }
});

// — Seed ———————————————————————————————————————————————————————————————————

async function seeded(): Promise<{ client: PGlite; db: TestDb }> {
  nextProjects();
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent'),
      ('${OTHER_PROJECT_ID}', '${ORGANIZATION_ID}', 'Other', 'other'),
      ('${SERVICE_ONLY_PROJECT_ID}', '${ORGANIZATION_ID}', 'Service only', 'service-only'),
      ('${ONE_NAMED_PROJECT_ID}', '${ORGANIZATION_ID}', 'One named', 'one-named'),
      ('${TWO_SERVICES_PROJECT_ID}', '${ORGANIZATION_ID}', 'Two services', 'two-services');
  `);
  const db = drizzle(client, { schema }) as unknown as TestDb;
  await insertOtelSpans(PROJECT_ID, baseSpans(), db);
  await insertOtelSpans(
    OTHER_PROJECT_ID,
    [span(50, { at: 0, projectId: OTHER_PROJECT_ID, traceId: traceId(1) })],
    db,
  );
  await seedTraceSummaries([
    { ...summary(traceId(1), new Date(T0), "prod"), agents: ["supervisor", "researcher"] },
    {
      ...summary(traceId(2), new Date(T0 + 10_000), "staging"),
      agents: ["supervisor", "researcher", "writer"],
    },
    { ...summary(traceId(3), new Date(T0 - 7_200_000), "dev"), agents: ["supervisor"] },
  ]);
  return { client, db };
}

/** A trace summary of the project, in an environment. */
function summary(trace: string, startedAt: Date, environment: string): TraceSummaryRow {
  return {
    projectId: PROJECT_ID,
    traceId: trace,
    startedAt,
    durationMs: 100,
    hasError: false,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: "0",
    environment,
    spansMaxReceivedAt: startedAt,
  };
}

/** The two traces of the seed and the one before the window. */
function baseSpans(): NewOtelSpan[] {
  const supervisor = { agentKey: "supervisor", agentSource: "semconv" } as const;
  const researcher = {
    agentKey: "researcher",
    agentSource: "heuristic",
    callerAgentKey: "supervisor",
  } as const;
  const writer = {
    agentKey: "writer",
    agentSource: "heuristic",
    callerAgentKey: "supervisor",
  } as const;
  const invoke = (name: string) => ({
    name: `invoke_agent ${name}`,
    operationName: "invoke_agent",
  });
  const tool = (name: string) => ({
    name: `execute_tool ${name}`,
    spanClass: "tool",
    operationName: "execute_tool",
    attributes: { "gen_ai.tool.name": name },
  });
  return [
    // Trace 1, prod.
    span(1, {
      at: 0,
      durationMs: 1_000,
      traceId: traceId(1),
      ...supervisor,
      ...invoke("supervisor"),
    }),
    span(2, {
      at: 10,
      durationMs: 50,
      traceId: traceId(1),
      ...supervisor,
      spanClass: "llm_call",
      costUsd: "0.01",
    }),
    span(3, {
      at: 100,
      durationMs: 500,
      traceId: traceId(1),
      ...researcher,
      ...invoke("researcher"),
    }),
    span(4, { at: 150, durationMs: 40, traceId: traceId(1), ...researcher, ...tool("search") }),
    span(5, { at: 200, durationMs: 50, traceId: traceId(1), ...researcher, ...tool("search") }),
    span(6, {
      at: 300,
      durationMs: 30,
      traceId: traceId(1),
      ...researcher,
      kind: 3,
      mcpServer: "docs-mcp",
      mcpRole: "consumed",
      spanClass: "llm_call",
      costUsd: "0.004",
    }),
    // Trace 2, staging.
    span(11, {
      at: 10_000,
      durationMs: 2_000,
      traceId: traceId(2),
      ...supervisor,
      ...invoke("supervisor"),
    }),
    span(12, {
      at: 10_010,
      durationMs: 50,
      traceId: traceId(2),
      ...supervisor,
      spanClass: "llm_call",
      costUsd: "0.02",
    }),
    span(13, {
      at: 10_100,
      durationMs: 900,
      traceId: traceId(2),
      ...researcher,
      ...invoke("researcher"),
    }),
    span(14, {
      at: 10_400,
      durationMs: 30,
      traceId: traceId(2),
      ...researcher,
      ...tool("search"),
      statusCode: 2,
    }),
    span(15, {
      at: 11_000,
      durationMs: 300,
      traceId: traceId(2),
      ...writer,
      ...invoke("writer"),
    }),
    // Before the window.
    span(30, { at: -7_200_000, traceId: traceId(3), ...supervisor, ...invoke("supervisor") }),
  ];
}

function traceId(index: number): string {
  return index.toString(16).padStart(32, "0");
}

function spanId(index: number): string {
  return index.toString(16).padStart(16, "0");
}

function span(index: number, overrides: Partial<NewOtelSpan> & { at: number }): NewOtelSpan {
  const { at, durationMs = 100, ...rest } = overrides;
  return {
    id: `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
    projectId: PROJECT_ID,
    receivedAt: new Date(T0 + at),
    traceId: traceId(100 + index),
    spanId: spanId(index),
    parentSpanId: null,
    name: "span",
    kind: 1,
    spanClass: "other",
    startedAt: new Date(T0 + at),
    endedAt: new Date(T0 + at + durationMs),
    durationMs,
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
    ...rest,
  };
}
