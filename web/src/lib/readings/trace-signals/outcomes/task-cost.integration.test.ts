import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { turn } from "@/lib/ledger/test-support";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { TASK_RULE_VERSION } from "@/lib/readings/trace-signals/outcomes/kinds";
import { type OutcomeRunDeps, recordOutcomes } from "@/lib/readings/trace-signals/outcomes/run";
import { computeProjectTraceSignals } from "@/lib/readings/trace-signals/signals/compute-job";
import {
  type Db,
  jobDeps,
  outcomeTestDeps,
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";

/**
 * The outcome reading stores each task's cost: its turns' model calls
 * (`turn-cost.ts`), summed on the task row with its tokens and whether every
 * call had a price. A cost read that fails or runs out of time leaves the
 * tasks unpriced, and the reading still finishes.
 */

const NOW = new Date("2026-09-02T00:00:00Z");

async function insertModelCall(session: string, at: number, n: number, model: string) {
  await seedTraceEvents([
    {
      id: randomUUID(),
      projectId: PROJECT_ID,
      type: "otlp_model_call",
      sessionId: session,
      occurredAt: new Date(at),
      receivedAt: new Date(at),
      ingestSource: "otlp",
      clientEventId: `otlp:model:${session}:${n}`,
      traceId: `${session}-trace`,
      tookMs: 800,
      inputTokens: 2000,
      outputTokens: 200,
      payload: { type: "otlp_model_call", derived_from: "otlp", model },
    },
  ]);
}

/** Two SDK runs whose agent also sends OpenTelemetry: `priced` with 3 priced calls, `partly` with one call of an unknown model. */
async function seeded(): Promise<{ client: PGlite; db: Db }> {
  const { client, db } = await setupDb();
  const runs = ["priced", "partly"].map((session) =>
    turn({ session, turnId: `t-${session}` })
      .search(["find_task"], { query: "find the task" })
      .invoke("find_task")
      .invoke("assign_task"),
  );
  await seedLedger(client, db, runs);
  for (const [i, run] of runs.entries()) {
    const start = run.rows()[0]!.occurredAt!.getTime();
    const session = i === 0 ? "priced" : "partly";
    for (let n = 0; n < (i === 0 ? 3 : 2); n++)
      await insertModelCall(
        session,
        start - 1_000 + n * 1_500,
        n,
        i === 1 && n === 1 ? "no-such-model" : "claude-sonnet-4-6",
      );
  }
  return { client, db };
}

async function read(
  db: Db,
  over: (budget: Parameters<typeof outcomeTestDeps>[1]) => Partial<OutcomeRunDeps> = () => ({}),
) {
  const result = await computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "manual" },
    jobDeps(db, NOW, [], {
      recordOutcomes: (projectId, input, budget) =>
        recordOutcomes(projectId, input, outcomeTestDeps(db, budget, over(budget))),
    }),
  );
  assert.equal(result.outcome, "completed");
}

async function tasks(client: PGlite) {
  const { rows } = await client.query<{
    session_id: string;
    cost_usd: string | null;
    tokens: number | null;
    priced: boolean | null;
    rule_version: number;
  }>(
    `select session_id, cost_usd, tokens, priced, rule_version from trace_task_outcomes where project_id = $1 order by session_id`,
    [PROJECT_ID],
  );
  return rows.map((row) => ({
    ...row,
    cost_usd: row.cost_usd === null ? null : Number(row.cost_usd),
  }));
}

test("a reading stores each task's cost, tokens and whether every call had a price", async () => {
  const { client, db } = await seeded();
  await read(db);
  assert.deepEqual(await tasks(client), [
    // One of its two calls has no price: the cost is the priced one's alone.
    {
      session_id: "partly",
      cost_usd: 0.009,
      tokens: 4_400,
      priced: false,
      rule_version: TASK_RULE_VERSION,
    },
    {
      session_id: "priced",
      cost_usd: 0.027,
      tokens: 6_600,
      priced: true,
      rule_version: TASK_RULE_VERSION,
    },
  ]);
  await client.close();
});

test("a cost read that fails or runs out of time leaves the tasks unpriced, and the reading finishes", async () => {
  const { client, db } = await seeded();
  const unpriced = [
    {
      session_id: "partly",
      cost_usd: null,
      tokens: null,
      priced: null,
      rule_version: TASK_RULE_VERSION,
    },
    {
      session_id: "priced",
      cost_usd: null,
      tokens: null,
      priced: null,
      rule_version: TASK_RULE_VERSION,
    },
  ];
  await read(db, () => ({
    loadTurnCosts: async () => {
      throw new Error("ClickHouse is down");
    },
  }));
  assert.deepEqual(await tasks(client), unpriced);

  await read(db, (budget) => {
    // The clock jumps to 50 ms before the deadline just before the costs are read, and the read never answers.
    let late = false;
    const deps = outcomeTestDeps(db, budget);
    return {
      now: () => (late ? new Date(budget.startedAt + budget.timeBudgetMs - 50) : budget.now()),
      loadTaskVerdicts: async (projectId, sessionIds) => {
        late = true;
        return deps.loadTaskVerdicts!(projectId, sessionIds);
      },
      loadTurnCosts: () => new Promise(() => {}),
    };
  });
  assert.deepEqual(await tasks(client), unpriced);
  await client.close();
});
