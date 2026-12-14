import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import "@/lib/synthesis/traces/clickhouse-write";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import {
  createDrizzleAgentOverrideStore,
  createDrizzleAgentStore,
} from "../adapters/drizzle-store";
import type { AgentWindow } from "../domain/types";

/**
 * RTL-2248: the reads of the Agents page beyond its activity (the list, an agent's page with its
 * tools and MCP servers, the handoffs, the environments and the nav check) on ClickHouse
 * (`clickhouse-agent-reads.ts`), with the overrides applied. The seed is the one of
 * `clickhouse-activity.integration.test.ts`, with tool and MCP spans added; the spans reach
 * ClickHouse through the app's writer.
 */

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const T0 = Date.parse("2026-11-10T09:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 86_400_000;
const WINDOW: AgentWindow = { since: new Date(T0 - HOUR), until: new Date(T0 + 3 * DAY) };
const AGENTS = ["supervisor", "researcher", "writer", "planner"];

type TestDb = Parameters<typeof createDrizzleAgentStore>[0] &
  Parameters<typeof createDrizzleAgentOverrideStore>[0] &
  NonNullable<Parameters<typeof insertOtelSpans>[2]> &
  NonNullable<Parameters<typeof refreshTraceSummaries>[1]>;

let client: PGlite;
let db: TestDb;

before(async () => {
  ({ client, db } = await seeded());
});

after(async () => {
  await client?.close();
});

test("RTL-2248: the list, an agent's page, the handoffs, the environments and the nav check", async () => {
  const before = await checkOtherReads("no override");
  assert.deepEqual(before.agents.sort(), [...AGENTS].sort(), "every agent listed");
  const overrides = createDrizzleAgentOverrideStore(db);
  await overrides.changeOverride(
    PROJECT_ID,
    { agentKey: "writer", mergedInto: "researcher" },
    "user_1",
  );
  await overrides.changeOverride(PROJECT_ID, { agentKey: "planner", hidden: true }, "user_1");
  await overrides.changeOverride(
    PROJECT_ID,
    { agentKey: "supervisor", displayName: "Boss" },
    "user_1",
  );
  const after = await checkOtherReads(
    "writer merged into researcher, planner hidden, supervisor renamed",
  );
  assert.deepEqual(after.agents.sort(), ["researcher", "supervisor"], "merged and hidden left out");
  assert.deepEqual(after.withHidden.sort(), ["planner", "researcher", "supervisor"]);
  assert.deepEqual(
    after.rows.find((row) => row.key === "researcher")?.mergedKeys,
    ["writer"],
    "the merged agent reads under its target",
  );
  assert.equal(after.rows.find((row) => row.key === "supervisor")?.displayName, "Boss");
});

/** The reads on the whole window and on staging only; returns the whole window's list. */
async function checkOtherReads(label: string) {
  const store = createDrizzleAgentStore(db);
  const windows: [string, AgentWindow][] = [
    ["the whole window", WINDOW],
    ["staging only", { ...WINDOW, environment: "staging" }],
  ];
  for (const [name, window] of windows) {
    const { agents, environments } = await store.listAgents(PROJECT_ID, window, {
      showHidden: true,
    });
    assert.ok(agents.length > 0, `${label}: agents ${name}`);
    assert.deepEqual(environments, ["prod", "staging"], `${label}: environments ${name}`);
    assert.deepEqual(await store.listAgentEnvironments(PROJECT_ID, window), ["prod", "staging"]);
    const handoffs = await store.listHandoffs(PROJECT_ID, window, { showHidden: true });
    if (window === WINDOW) assert.ok(handoffs.length > 0, `${label}: handoffs ${name}`);
    assert.ok(
      handoffs.every((edge) => edge.from !== edge.to),
      `${label}: no self-edge ${name}`,
    );
    assert.equal(await store.getAgent(PROJECT_ID, "nobody", window), null);
    for (const key of AGENTS) {
      const detail = await store.getAgent(PROJECT_ID, key, window);
      if (key === "supervisor" && name === "the whole window") {
        assert.ok(detail && detail.tools.length >= 2, "tools read");
        assert.ok(detail && detail.mcpServers.length >= 1, "MCP servers read");
      }
    }
  }
  const projects = await store.projectsWithAgents(
    [OTHER_PROJECT_ID, "44444444-4444-4444-8444-444444444444", PROJECT_ID],
    new Date(T0 + 3 * DAY),
  );
  assert.deepEqual(projects.sort(), [OTHER_PROJECT_ID, PROJECT_ID].sort());
  const shown = await store.listAgents(PROJECT_ID, WINDOW);
  const all = await store.listAgents(PROJECT_ID, WINDOW, { showHidden: true });
  return {
    agents: shown.agents.map((row) => row.key),
    withHidden: all.agents.map((row) => row.key),
    rows: all.agents,
  };
}

// — Seed ————————————————————————————————————————————————————————————————————

async function seeded(): Promise<{ client: PGlite; db: TestDb }> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent'),
      ('${OTHER_PROJECT_ID}', '${ORGANIZATION_ID}', 'Other', 'other');
  `);
  const db = drizzle(client, { schema }) as unknown as TestDb;
  await insertOtelSpans(PROJECT_ID, [...variedSpans(), ...toolSpans(), errorTypeRun()], db);
  // Another project's spans, in the same traces and window: never read.
  await insertOtelSpans(
    OTHER_PROJECT_ID,
    variedSpans()
      .slice(0, 50)
      .map((row) => ({
        ...row,
        id: row.id.replace("00000000-", "99999999-"),
        projectId: OTHER_PROJECT_ID,
        statusCode: 2,
      })),
    db,
  );
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  return { client, db };
}

/**
 * 60 traces over three days, 10 spans each: failures by status, by `error.type` only and by both,
 * nested callers, self-calls, spans with no agent, runs across midnight, and two environments.
 */
function variedSpans(): NewOtelSpan[] {
  return Array.from({ length: 600 }, (_, index) => {
    const agent = (index * 7 + Math.floor(index / 10)) % 5;
    const trace = index % 60;
    return span(5_000 + index, {
      at: ((index * 37) % 72) * HOUR + index * 11,
      traceId: traceId(5_000 + trace),
      durationMs: 50 + ((index * 131) % 4_000),
      agentKey: AGENTS[agent] ?? null,
      callerAgentKey: index % 3 === 0 ? null : (AGENTS[(agent + (index % 3)) % 4] ?? null),
      operationName: index % 4 === 0 ? "invoke_agent" : null,
      costUsd: index % 2 === 0 ? String((index % 17) / 1_000_000) : null,
      statusCode: index % 41 === 0 ? 2 : 1,
      attributes: {
        ...(index % 29 === 0 ? { "error.type": "timeout" } : { note: "x" }),
        "deployment.environment": trace % 3 === 0 ? "staging" : "prod",
      },
    });
  });
}

/** 40 tool and MCP spans of the agents in the traces above: named by attribute or by span name. */
function toolSpans(): NewOtelSpan[] {
  return Array.from({ length: 40 }, (_, index) => {
    const tool = ["search", "fetch", ""][index % 3] ?? "";
    return span(7_000 + index, {
      at: ((index * 13) % 70) * HOUR + index,
      traceId: traceId(5_000 + (index % 60)),
      durationMs: 10 + ((index * 97) % 900),
      agentKey: AGENTS[index % 4] ?? null,
      spanClass: index % 5 === 4 ? "other" : "tool",
      name: index % 2 === 0 ? `execute_tool ${tool || "lookup"}` : "call",
      statusCode: index % 7 === 0 ? 2 : 1,
      mcpServer: index % 4 === 0 ? (index % 8 === 0 ? "files" : "search") : null,
      mcpRole: index % 4 === 0 ? (index % 3 === 0 ? "served" : "consumed") : null,
      attributes: {
        ...(tool ? { "gen_ai.tool.name": tool } : {}),
        ...(index % 11 === 0 ? { "error.type": "timeout" } : {}),
      },
    });
  });
}

/** One run of `writer`, five days in, failed by `error.type` alone. */
function errorTypeRun(): NewOtelSpan {
  return span(8_000, {
    at: 5 * DAY + 60_000,
    traceId: traceId(8_000),
    agentKey: "writer",
    attributes: { "error.type": "rate_limited" },
  });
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
