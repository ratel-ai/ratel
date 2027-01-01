import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { turn } from "@/lib/ledger/test-support";
import { seedSpans, seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import {
  hasCostedModelCalls,
  loadTurnCosts,
} from "@/lib/readings/trace-signals/outcomes/turn-cost";
import {
  type Db,
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { loadTurnDetail } from "@/lib/views/traces/turn-detail";

/**
 * The cost reader over a real schema: SDK runs take their linked OpenTelemetry
 * model calls (ClickHouse), every other turn the `events` rows of its traces
 * (Postgres), and no call counts twice.
 */

async function insertModelCall(opts: {
  session: string;
  trace: string;
  at: number;
  n: number;
  model?: string;
  /** Also stores the call's span, which reported this many cached input tokens. */
  cachedTokens?: number;
}) {
  const at = new Date(opts.at);
  const spanId = `${opts.trace}-span-${opts.n}`;
  if (opts.cachedTokens !== undefined)
    await seedSpans([
      {
        id: randomUUID(),
        projectId: PROJECT_ID,
        traceId: opts.trace,
        spanId,
        name: "chat",
        kind: 3,
        spanClass: "llm_call",
        startedAt: at,
        endedAt: new Date(opts.at + 800),
        durationMs: 800,
        statusCode: 0,
        inputTokens: 2000,
        outputTokens: 200,
        cachedTokens: opts.cachedTokens,
        attributes: {},
        receivedAt: at,
      },
    ]);
  await seedTraceEvents([
    {
      id: randomUUID(),
      projectId: PROJECT_ID,
      type: "otlp_model_call",
      sessionId: opts.session,
      occurredAt: at,
      receivedAt: at,
      ingestSource: "otlp",
      clientEventId: `otlp:model:${opts.trace}:${opts.n}`,
      traceId: opts.trace,
      spanId,
      tookMs: 800,
      inputTokens: 2000,
      outputTokens: 200,
      payload: {
        type: "otlp_model_call",
        derived_from: "otlp",
        model: opts.model ?? "claude-sonnet-4-6",
      },
    },
  ]);
}

/** One SDK run in `session` whose agent also sends `calls` model calls (same session). */
async function seedLinkedRun(
  client: PGlite,
  db: Db,
  session: string,
  calls: number,
  model?: (n: number) => string,
): Promise<{ turnId: string; start: number }> {
  const fixture = turn({ session, turnId: `t-${session}` })
    .search(["find_task"], { query: "find the task" })
    .invoke("find_task")
    .invoke("assign_task");
  await seedLedger(client, db, [fixture]);
  const start = fixture.rows()[0]!.occurredAt!.getTime();
  for (let n = 0; n < calls; n++)
    await insertModelCall({
      session,
      trace: `${session}-trace`,
      at: start - 1_000 + n * 1_500,
      n,
      model: model?.(n),
    });
  return { turnId: await turnOf(client, session), start };
}

async function turnOf(client: PGlite, session: string): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `select id from trace_turns where session_id = $1`,
    [session],
  );
  assert.equal(rows.length, 1);
  return rows[0]!.id;
}

const close = (actual: number | null | undefined, expected: number) =>
  assert.ok(actual != null && Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test("an SDK run's cost is its linked model calls', the cost its Traces page shows", async () => {
  const { client, db } = await setupDb();
  const { turnId } = await seedLinkedRun(client, db, "both-0", 3);

  const costs = await loadTurnCosts(PROJECT_ID, [turnId], db);
  const detail = await loadTurnDetail(PROJECT_ID, turnId, db);
  // 2,000 in at $3/M plus 200 out at $15/M is $0.009 a call.
  assert.deepEqual(costs.get(turnId), {
    costUsd: 0.027,
    tokens: 6_600,
    priced: true,
    source: "linked",
  });
  assert.equal(costs.get(turnId)?.costUsd, detail?.linked?.costUsd);
  await client.close();
});

test("a linked call's cached input is read from its span and priced at the cache rate", async () => {
  const { client, db } = await setupDb();
  const { turnId, start } = await seedLinkedRun(client, db, "cached-0", 1);
  await insertModelCall({
    session: "cached-0",
    trace: "cached-0-trace",
    at: start + 500,
    n: 1,
    cachedTokens: 1_500,
  });

  const costs = await loadTurnCosts(PROJECT_ID, [turnId], db);
  const detail = await loadTurnDetail(PROJECT_ID, turnId, db);
  // $0.009 for the call without a cache; 500 in at $3/M, 1,500 cached at $0.3/M and
  // 200 out at $15/M is $0.00495 for the other.
  close(costs.get(turnId)?.costUsd, 0.01395);
  close(detail?.linked?.costUsd, 0.01395);
  assert.equal(costs.get(turnId)?.tokens, 4_400);
  await client.close();
});

test("a trace two turns share is split between them, and a trace an SDK run linked is not read again", async () => {
  const { client, db } = await setupDb();
  // Two SDK runs whose events carry one trace, with no linked calls: the trace's events rows are split.
  const shared = "f".repeat(32);
  await seedLedger(client, db, [
    turn({ session: "a", traceId: shared }).search(["find_task"]).invoke("find_task"),
    turn({ session: "b", traceId: shared }).search(["find_task"]).invoke("find_task"),
  ]);
  // An SDK run that links its trace's model calls, and the OpenTelemetry turn of that same trace.
  const linkedTrace = "e".repeat(32);
  const sdk = turn({ session: "sdk", traceId: linkedTrace })
    .search(["find_task"])
    .invoke("find_task");
  await seedLedger(client, db, [sdk]);
  const start = sdk.rows()[0]!.occurredAt!.getTime();
  for (let n = 0; n < 2; n++)
    await insertModelCall({ session: linkedTrace, trace: linkedTrace, at: start + n * 500, n });
  await seedLedger(
    client,
    db,
    [turn({ lane: "otlp", traceId: linkedTrace, session: "otel" }).end("find_task")],
    (row) => ({ ...row, ingestSource: "otlp", payload: { derived_from: "otlp" } }),
  );
  await client.exec(`
    insert into events (project_id, trace_id, cost_usd, input_tokens, output_tokens) values
      ('${PROJECT_ID}', '${shared}', 0.02, 80, 20),
      ('${PROJECT_ID}', '${shared}', 0.04, 150, 50),
      ('${PROJECT_ID}', '${linkedTrace}', 0.5, 4000, 400);
  `);
  const [a, b, run, otel] = await Promise.all(
    ["a", "b", "sdk", "otel"].map((session) => turnOf(client, session)),
  );

  const costs = await loadTurnCosts(PROJECT_ID, [a!, b!, run!, otel!], db);
  for (const id of [a!, b!]) {
    close(costs.get(id)?.costUsd, 0.03);
    assert.equal(costs.get(id)?.tokens, 150);
    assert.equal(costs.get(id)?.source, "events");
    assert.equal(costs.get(id)?.priced, true);
  }
  assert.deepEqual(costs.get(run!), {
    costUsd: 0.018,
    tokens: 4_400,
    priced: true,
    source: "linked",
  });
  assert.equal(costs.has(otel!), false, "the trace's calls count once, on the SDK run");
  await client.close();
});

test("a call with no price, or a cut read, leaves a turn not fully priced", async () => {
  const { client, db } = await setupDb();
  const partly = await seedLinkedRun(client, db, "partly", 2, (n) =>
    n === 0 ? "claude-sonnet-4-6" : "no-such-model",
  );
  const cut = await seedLinkedRun(client, db, "cut", 3);
  const otel = "d".repeat(32);
  await seedLedger(
    client,
    db,
    [turn({ lane: "otlp", traceId: otel, session: "otel" }).end("find_task")],
    (row) => ({ ...row, ingestSource: "otlp", payload: { derived_from: "otlp" } }),
  );
  await client.exec(`
    insert into events (project_id, trace_id, cost_usd, input_tokens, output_tokens) values
      ('${PROJECT_ID}', '${otel}', 0.01, 100, 10),
      ('${PROJECT_ID}', '${otel}', null, 100, 10);
  `);
  const otelTurn = await turnOf(client, "otel");

  const costs = await loadTurnCosts(PROJECT_ID, [partly.turnId, cut.turnId, otelTurn], db);
  assert.deepEqual(costs.get(partly.turnId), {
    costUsd: 0.009,
    tokens: 4_400,
    priced: false,
    source: "linked",
  });
  assert.equal(costs.get(cut.turnId)?.priced, true);
  assert.deepEqual(costs.get(otelTurn), {
    costUsd: 0.01,
    tokens: 220,
    priced: false,
    source: "events",
  });

  const capped = await loadTurnCosts(PROJECT_ID, [cut.turnId], db, { maxLinkRows: 2 });
  assert.equal(capped.get(cut.turnId)?.priced, false, "the third call was cut");
  await client.close();
});

test("a project whose model calls come only by linking still has costed calls", async () => {
  const { client, db } = await setupDb();
  const { start } = await seedLinkedRun(client, db, "both-0", 1);
  const window = { from: new Date(start - 86_400_000), to: new Date(start + 86_400_000) };
  assert.equal(await hasCostedModelCalls(PROJECT_ID, window, db), true);
  const before = { from: new Date(start - 3 * 86_400_000), to: new Date(start - 86_400_000) };
  assert.equal(await hasCostedModelCalls(PROJECT_ID, before, db), false);
  await client.close();
});
