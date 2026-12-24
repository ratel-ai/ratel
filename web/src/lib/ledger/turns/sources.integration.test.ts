import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { seedSpans, seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { clearTraceTables } from "@/lib/platform/clickhouse/test-rows";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { StepDraft, TurnDraft } from "../types";
import { writeTurnPage } from "./queries";

/**
 * The source of a turn (FCI-82): the agent and the MCP server of its root spans, written with the
 * turn by the build; older turns are filled by `backfill-sources.ts`.
 */

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const T0 = new Date("2026-12-01T10:00:00Z");

type Db = ReturnType<typeof getDb>;

async function setup(): Promise<{ client: PGlite; db: Db }> {
  // The spans and the events are stored in ClickHouse: every test starts with empty tables.
  await clearTraceTables();
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug)
    values ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent');
  `);
  return { client, db: drizzle(client) as unknown as Db };
}

let spanSeq = 0;
async function span(
  _client: PGlite,
  traceId: string,
  over: {
    parent?: string | null;
    agentKey?: string | null;
    mcpServer?: string | null;
    mcpRole?: "provided" | "consumed" | null;
    offsetMs?: number;
  } = {},
): Promise<void> {
  spanSeq += 1;
  const started = new Date(T0.getTime() + (over.offsetMs ?? spanSeq));
  await seedSpans([
    {
      id: randomUUID(),
      projectId: PROJECT_ID,
      traceId,
      spanId: `span-${spanSeq}`,
      parentSpanId: over.parent ?? null,
      name: "span",
      kind: 1,
      spanClass: "other",
      startedAt: started,
      endedAt: started,
      durationMs: 0,
      statusCode: 0,
      attributes: {},
      agentKey: over.agentKey ?? null,
      mcpServer: over.mcpServer ?? null,
      mcpRole: over.mcpRole ?? null,
    },
  ]);
}

function turn(turnKey: string, steps: StepDraft[] = []): TurnDraft {
  return {
    sessionId: "sess-a",
    sourceId: null,
    turnKey,
    turnSource: turnKey.startsWith("otlp:") ? "otlp" : "inferred",
    lane: turnKey.startsWith("otlp:") ? "otlp" : "runtime",
    endUserKey: null,
    status: "closed",
    endedBy: "idle",
    startedAt: T0,
    endedAt: T0,
    lastReceivedAt: T0,
    searchCount: 0,
    invokeCount: steps.length,
    errorCount: 0,
    distinctTools: steps.length,
    reSearchCount: 0,
    hitsTotal: 0,
    abandoned: null,
    detour: false,
    firstTry: null,
    clockSuspect: false,
    steps,
  };
}

function invokeStep(traceEventId: string): StepDraft {
  return {
    ordinal: 1,
    kind: "invoke",
    eventType: "skill_invoke",
    traceEventId,
    endTraceEventId: null,
    declared: false,
    occurredAt: T0,
    receivedAt: T0,
    endOccurredAt: null,
    endReceivedAt: null,
    gapMs: null,
    searchOrdinal: null,
    searchType: null,
    queryHash: null,
    topK: null,
    hitCount: null,
    hitIds: null,
    hitScores: null,
    targetType: "skill",
    targetId: "skill-a",
    invocationId: null,
    outcome: "ok",
    tookMs: null,
    offeredByOrdinal: null,
    offeredSearchOrdinal: null,
    offeredRank: null,
    firstSearchRank: null,
  };
}

async function write(db: Db, turns: TurnDraft[]): Promise<void> {
  await writeTurnPage(
    { projectId: PROJECT_ID, turns, orphanedTurnIds: [], through: T0.toISOString(), now: T0 },
    db,
  );
}

async function sources(
  client: PGlite,
): Promise<Record<string, { agent: string | null; mcp: string | null }>> {
  const { rows } = await client.query<{
    turn_key: string;
    agent_key: string | null;
    mcp_server: string | null;
  }>("select turn_key, agent_key, mcp_server from trace_turns order by turn_key");
  return Object.fromEntries(
    rows.map((r) => [r.turn_key, { agent: r.agent_key, mcp: r.mcp_server }]),
  );
}

async function seedThreeKinds(client: PGlite): Promise<void> {
  // An agent run: its root names the agent, and a child calls an MCP server as a client.
  await span(client, "t-agent", { agentKey: "support-bot" });
  await span(client, "t-agent", {
    parent: "span-1",
    agentKey: "support-bot",
    mcpServer: "github",
    mcpRole: "consumed",
  });
  // An MCP tool call: the root is the server's side.
  await span(client, "t-mcp", { mcpServer: "ratel-mcp", mcpRole: "provided" });
  // Neither: a plain root span.
  await span(client, "t-none");
}

test("the build writes the agent and the MCP server of each turn's root spans", async () => {
  const { client, db } = await setup();
  await seedThreeKinds(client);

  await write(db, [turn("otlp:t-agent"), turn("otlp:t-mcp"), turn("otlp:t-none")]);

  assert.deepEqual(await sources(client), {
    "otlp:t-agent": { agent: "support-bot", mcp: null },
    "otlp:t-mcp": { agent: null, mcp: "ratel-mcp" },
    "otlp:t-none": { agent: null, mcp: null },
  });
});

test("a root with no agent takes the agent of the trace's first span that names one", async () => {
  const { client, db } = await setup();
  await span(client, "t-wrapped", { offsetMs: 0 });
  await span(client, "t-wrapped", { parent: "x", agentKey: "planner", offsetMs: 5 });
  await span(client, "t-wrapped", { parent: "x", agentKey: "writer", offsetMs: 9 });

  await write(db, [turn("otlp:t-wrapped")]);

  assert.deepEqual((await sources(client))["otlp:t-wrapped"], { agent: "planner", mcp: null });
});

test("a runtime turn takes the source of the traces of its steps' events", async () => {
  const { client, db } = await setup();
  await span(client, "t-runtime", { agentKey: "sdk-agent" });
  const eventId = randomUUID();
  await seedTraceEvents([
    {
      id: eventId,
      projectId: PROJECT_ID,
      type: "skill_invoke",
      clientEventId: "c-1",
      payload: {},
      traceId: "t-runtime",
    },
  ]);

  await write(db, [turn("inferred:e-1", [invokeStep(eventId)])]);

  assert.deepEqual((await sources(client))["inferred:e-1"], { agent: "sdk-agent", mcp: null });
});

test("a rebuild of a turn whose spans arrived late fills its source", async () => {
  const { client, db } = await setup();
  await write(db, [turn("otlp:t-late")]);
  assert.deepEqual((await sources(client))["otlp:t-late"], { agent: null, mcp: null });

  await span(client, "t-late", { agentKey: "late-agent" });
  await write(db, [turn("otlp:t-late")]);

  assert.deepEqual((await sources(client))["otlp:t-late"], { agent: "late-agent", mcp: null });
});
