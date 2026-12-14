import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { seedSpans } from "@/lib/platform/clickhouse/seed/test-support";
import { clearTraceTables } from "@/lib/platform/clickhouse/test-rows";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  BACKFILL_TURN_SOURCES_JOB,
  backfillTurnSources,
  enqueueDueSourceBackfills,
} from "./backfill-sources";

/**
 * The backfill of turn sources (FCI-96): the turns stored before migration 0146 get their agent and
 * MCP server in small batches, a job at a time, and a second run changes nothing.
 */

const ORGANIZATION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const T0 = new Date("2026-12-01T10:00:00Z");

type Db = ReturnType<typeof getDb>;

async function setup(): Promise<{ client: PGlite; db: Db }> {
  // The spans are stored in ClickHouse: every test starts with empty tables.
  await clearTraceTables();
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION_ID}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug)
    values ('${PROJECT_ID}', '${ORGANIZATION_ID}', 'Agent', 'agent');
  `);
  return { client, db: drizzle(client) as unknown as Db };
}

/** An OTLP turn stored before 0146 (no source), and its root span (in ClickHouse). */
async function oldTurn(
  client: PGlite,
  traceId: string,
  root: { agentKey?: string; mcpServer?: string },
): Promise<void> {
  await client.query(
    `insert into trace_turns (project_id, session_id, turn_key, turn_source, lane, status,
       started_at, ended_at, last_received_at)
     values ($1, 's', $2, 'otlp', 'otlp', 'closed', $3, $3, $3)`,
    [PROJECT_ID, `otlp:${traceId}`, T0.toISOString()],
  );
  await seedSpans([
    {
      id: randomUUID(),
      projectId: PROJECT_ID,
      traceId,
      spanId: traceId,
      name: "root",
      kind: 1,
      spanClass: "other",
      startedAt: T0,
      endedAt: T0,
      durationMs: 0,
      statusCode: 0,
      attributes: {},
      agentKey: root.agentKey ?? null,
      mcpServer: root.mcpServer ?? null,
      mcpRole: root.mcpServer ? "provided" : null,
    },
  ]);
}

async function sources(client: PGlite): Promise<Record<string, string>> {
  const { rows } = await client.query<{ turn_key: string; agent_key: string; mcp_server: string }>(
    "select turn_key, agent_key, mcp_server from trace_turns order by turn_key",
  );
  return Object.fromEntries(
    rows.map((r) => [r.turn_key, `${r.agent_key ?? "-"}/${r.mcp_server ?? "-"}`]),
  );
}

async function queued(client: PGlite): Promise<unknown[]> {
  const { rows } = await client.query<{ payload: unknown }>(
    `select payload from jobs where kind = $1 and status = 'queued' order by created_at`,
    [BACKFILL_TURN_SOURCES_JOB],
  );
  return rows.map((r) => r.payload);
}

/** Runs the queued backfill jobs one after another, as the drain would, and counts them. */
async function drain(client: PGlite, db: Db): Promise<number> {
  let runs = 0;
  for (;;) {
    const { rows } = await client.query<{ id: string; payload: unknown }>(
      `update jobs set status = 'running' where id = (
         select id from jobs where kind = $1 and status = 'queued' order by created_at limit 1)
       returning id, payload`,
      [BACKFILL_TURN_SOURCES_JOB],
    );
    const job = rows[0];
    if (!job) return runs;
    await backfillTurnSources(PROJECT_ID, job.payload, { db, batchSize: 1, timeBudgetMs: 0 });
    await client.query(`update jobs set status = 'done' where id = $1`, [job.id]);
    runs += 1;
  }
}

test("old turns get their source a batch at a time, and a turn that has one keeps it", async () => {
  const { client, db } = await setup();
  await oldTurn(client, "t-agent", { agentKey: "planner" });
  await oldTurn(client, "t-mcp", { mcpServer: "ratel-mcp" });
  await oldTurn(client, "t-none", {});
  await oldTurn(client, "t-set", { agentKey: "from-spans" });
  await client.exec(`update trace_turns set agent_key = 'kept' where turn_key = 'otlp:t-set'`);

  assert.deepEqual(await enqueueDueSourceBackfills(db), { enqueued: 1 });
  const runs = await drain(client, db);

  assert.ok(runs >= 3, `one small batch per job (${runs} jobs)`);
  assert.deepEqual(await sources(client), {
    "otlp:t-agent": "planner/-",
    "otlp:t-mcp": "-/ratel-mcp",
    "otlp:t-none": "-/-",
    "otlp:t-set": "kept/-",
  });
});

test("the backfill is safe to run twice, and a project is queued once", async () => {
  const { client, db } = await setup();
  await oldTurn(client, "t-agent", { agentKey: "planner" });
  await oldTurn(client, "t-none", {});
  await enqueueDueSourceBackfills(db);
  await drain(client, db);
  const once = await sources(client);

  assert.deepEqual(await enqueueDueSourceBackfills(db), { enqueued: 0 }, "it ran for the project");
  await backfillTurnSources(PROJECT_ID, null, { db, batchSize: 1, timeBudgetMs: 60_000 });

  assert.deepEqual(await sources(client), once);
  assert.deepEqual(await queued(client), [], "a run that reached the end queues nothing");
});

test("a run that stops on its budget queues the next one from where it stopped", async () => {
  const { client, db } = await setup();
  await oldTurn(client, "t-a", { agentKey: "a" });
  await oldTurn(client, "t-b", { agentKey: "b" });

  const result = await backfillTurnSources(PROJECT_ID, null, { db, batchSize: 1, timeBudgetMs: 0 });

  assert.equal(result.done, false);
  const [next] = (await queued(client)) as { afterId: string }[];
  assert.equal(typeof next?.afterId, "string");
});
