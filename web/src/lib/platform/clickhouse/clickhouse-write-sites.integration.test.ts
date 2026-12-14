import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { indexSpans } from "@/lib/ingest/otlp/attr-resolve";
import { deriveSpanDimensions } from "@/lib/ingest/otlp/dimensions";
import { backfillEntityDimensions } from "@/lib/ingest/otlp/dimensions/backfill";
import { insertEventsWithMetrics, insertOtelSpans } from "@/lib/ingest/otlp/queries";
import { createGenAiLogStore } from "@/lib/ingest/otlp/semconv/gen-ai-log-store";
import { toOtelSpanRows } from "@/lib/ingest/otlp/span-rows";
import { BARE_TRACE, ingestSessionUserExport, TRACE } from "@/lib/ingest/otlp/test-support";
import type { DecodedSpan } from "@/lib/ingest/otlp/types";
import { applyReprocessPlan } from "@/lib/ingest/otlp-raw/reprocess-store";
import { setTracePropertyState } from "@/lib/ingest/properties/store";
import {
  ingestPropertyExport,
  propertyExport,
  testPropertyIngest,
} from "@/lib/ingest/properties/test-support";
import "@/lib/ingest/trace-events/clickhouse-write";
import "@/lib/ledger/turns/clickhouse-write";
import {
  resetSiteQuality,
  tagExperimentTraces,
} from "@/lib/console/seed/site-copilot-quality-store";
import { buildFixtureTurns, turn } from "@/lib/ledger/test-support";
import { writeTurnPage } from "@/lib/ledger/turns/queries";
import * as run from "@/lib/ledger/turns/run-sessions-test-support";
import {
  type Db,
  PROJECT_ID as P,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { writeTaskPlacement } from "@/lib/readings/trace-signals/workflows/place-queries";
import { repriceUnpriced } from "@/lib/synthesis/model-pricing/reprice";
import "@/lib/synthesis/traces/clickhouse-write";
import { backfillTraceProperties } from "@/lib/synthesis/traces/property-backfill";
import { erasePropertyValues } from "@/lib/synthesis/traces/property-values";
import { backfillSessionUserIds } from "@/lib/synthesis/traces/session-user-backfill";
import { backfillSpanAttributes } from "@/lib/synthesis/traces/span-attribute-backfill";
import { refreshTraceSummaries } from "@/lib/synthesis/traces/summary-refresh";
import { linkRunTasks } from "@/lib/views/sandboxes/run-tasks";
import "@/lib/views/scorers/clickhouse-write";
import { backfillState, dayOf, runBackfills, startBackfill } from "./backfill";
import { RECONCILE_SETTLE_MS, reconcile } from "./reconcile";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "./test-support";
import { selectRows } from "./write";

/**
 * Each write site that changes telemetry in place, run through its own function against Postgres
 * (PGlite) and a real ClickHouse: right after it returns, the columns it changed are the same in
 * both stores. Nothing here writes to ClickHouse by hand: a site whose own write names a wrong
 * table or key fails. Seeds that stand for old rows (stored before a column existed) are raw SQL;
 * the backfill loads them, as it does for old rows in production, before the site runs. Against
 * `TEST_CLICKHOUSE_URL`; without it, nothing runs here.
 */

let ch: TestClickHouse;
let restore: () => Promise<void>;
const skip = CLICKHOUSE_SKIP;

before(async () => {
  if (skip) return;
  ch = await createTestClickHouse();
  // The sites write to this ClickHouse themselves, as in production.
  restore = await setClickHouseForWrites(ch.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await ch.drop();
});

// --- the sites -----------------------------------------------------------------------------------

test("reprice: the cost a re-price gives spans and model calls", { skip }, async () => {
  const { client, db } = await setup();
  for (const n of [1, 2]) {
    await client.query(
      `insert into otel_spans (id, project_id, trace_id, span_id, name, kind, span_class, started_at,
         ended_at, duration_ms, status_code, model, input_tokens, output_tokens, attributes)
       values ($1, $2, 'tr', $3, 'chat', 1, 'llm_call', now(), now(), 1, 0, 'gpt-4o', 1000000, 0, '{}')`,
      [uuid(n), P, `span${n}`],
    );
  }
  await insertEventsWithMetrics(P, [modelCall("h1", "tr", { costUsd: null })], db);
  await loadOldRows(db);
  await assertSame(db, "spans", 2);
  await assertSame(db, "model_calls", 1);

  const repriced = await repriceUnpriced(db, { projectId: P });
  assert.deepEqual(repriced, { spans: 2, events: 1 });
  await assertSame(db, "spans", 2);
  await assertSame(db, "model_calls", 1);
  assert.deepEqual(await chValues(`SELECT toString(cost_usd) AS v FROM spans FINAL`), [
    "2.5",
    "2.5",
  ]);
});

test("gen-ai log store: a restated model call", { skip }, async () => {
  const { db } = await setup();
  await insertEventsWithMetrics(P, [modelCall("h1", "tr"), modelCall("h2", "tr2")], db);

  const restated = await createGenAiLogStore(() => db).restateCalls(P, [
    modelCall("h2", "tr2", { model: "gpt-5", costUsd: "0.400000" }),
  ]);
  assert.equal(restated, 1);
  await assertSame(db, "model_calls", 2);
  assert.deepEqual(await chValues(`SELECT model AS v FROM model_calls FINAL`), ["gpt-4o", "gpt-5"]);
});

test("reprocess store: a patched model call and an inserted one", { skip }, async () => {
  const { db, client } = await setup();
  await insertEventsWithMetrics(P, [modelCall("h1", "tr")], db);
  const [stored] = (await client.query<{ id: string }>(`select id from events`)).rows;
  const patched = modelCall("h1", "tr", { model: "gpt-4.1", costUsd: "0.020000" });

  await applyReprocessPlan(db, P, {
    updates: [
      {
        eventId: stored!.id,
        before: {} as never,
        event: { model: "gpt-4.1", costUsd: "0.020000" } as never,
        metric: patched.metric,
      },
    ],
    inserts: [modelCall("h9", "tr9")],
    unchanged: 0,
    conflicting: 0,
  });
  await assertSame(db, "model_calls", 2);
  assert.deepEqual(await chValues(`SELECT model AS v FROM model_calls FINAL`), [
    "gpt-4.1",
    "gpt-4o",
  ]);
});

test("property backfill and erase: properties of spans and traces", { skip }, async () => {
  const { client, db } = await setup();
  await ingestPropertyExport(db, propertyExport(TRACE), {
    properties: testPropertyIngest(db).capture,
  });
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  // The raw store pruned the export: the fill reads the spans' own attributes.
  await client.exec(`delete from otlp_raw_exports`);
  await assertSame(db, "spans", 2);
  await assertSame(db, "traces", 1);

  await setTracePropertyState(P, "app.plan", "indexed", db);
  const filled = await backfillTraceProperties(db, { projectId: P, apply: true });
  assert.deepEqual([filled.spans, filled.summaries], [2, 1]);
  await assertSame(db, "spans", 2);
  await assertSame(db, "traces", 1);
  assert.deepEqual(await chValues(`SELECT properties['app.plan'] AS v FROM traces FINAL`), ["pro"]);

  assert.deepEqual(await erasePropertyValues(db, P, "organization", 1), { spans: 2, traces: 1 });
  await assertSame(db, "spans", 2);
  await assertSame(db, "traces", 1);
  assert.deepEqual(
    await chValues(
      `SELECT toString(mapContains(properties, 'organization')) AS v FROM spans FINAL`,
    ),
    ["0", "0"],
  );
});

test("span attribute backfill: the sender's keys from the raw store", { skip }, async () => {
  const { client, db } = await setup();
  await ingestPropertyExport(db, attributeExport());
  // A span stored before RTL-1775: its own keys were not kept.
  await client.query(`update otel_spans set attributes = $1::jsonb`, [
    JSON.stringify({ "gen_ai.operation.name": "invoke_agent" }),
  ]);
  await loadOldRows(db);
  await assertSame(db, "spans", 1);

  const filled = await backfillSpanAttributes(db, { projectId: P, apply: true });
  assert.equal(filled.spans, 1);
  await assertSame(db, "spans", 1);
  assert.deepEqual(await chValues(`SELECT attributes['shop.market'] AS v FROM spans FINAL`), [
    "it",
  ]);
});

test("session and user backfill: ids of spans and traces", { skip }, async () => {
  const { client, db } = await setup();
  await ingestSessionUserExport(db);
  await refreshTraceSummaries({ visibilityLagMs: 0 }, db);
  // Rows stored before migration 0056.
  await client.exec(`
    update otel_spans set session_id = null, end_user_id = null;
    update otel_trace_summaries set session_id = null, end_user_id = null;
  `);
  await loadOldRows(db);
  await assertSame(db, "spans", 3);
  await assertSame(db, "traces", 2);

  const filled = await backfillSessionUserIds(db, { apply: true });
  assert.equal(filled.summaries, 1);
  await assertSame(db, "spans", 3);
  await assertSame(db, "traces", 2);
  assert.deepEqual(
    await chValues(`SELECT concat(trace_id, '=', ifNull(session_id, '')) AS v FROM traces FINAL`),
    [`${TRACE}=conv-42`, `${BARE_TRACE}=`],
  );
});

test("entity dimensions backfill: agent and MCP columns of spans", { skip }, async () => {
  const { client, db } = await setup();
  const spans = dimensionSpans();
  await insertOtelSpans(
    P,
    toOtelSpanRows(P, spans, undefined, {
      dimensions: deriveSpanDimensions(spans, indexSpans(spans)),
    }),
    db,
  );
  // Spans stored before migration 0106.
  await client.exec(`update otel_spans set agent_key = null, agent_source = null,
    caller_agent_key = null, mcp_server = null, mcp_server_source = null, mcp_role = null`);
  await loadOldRows(db);
  await assertSame(db, "spans", 2);

  const filled = await backfillEntityDimensions(db, { projectId: P, apply: true });
  assert.equal(filled.spans, 2);
  await assertSame(db, "spans", 2);
  assert.deepEqual(await chValues(`SELECT ifNull(agent_key, '') AS v FROM spans FINAL`), [
    "researcher",
    "supervisor",
  ]);
});

test("site copilot quality seed: experiment tags on spans, and its reset", { skip }, async () => {
  const { client, db } = await setup();
  await insertOtelSpans(P, toOtelSpanRows(P, dimensionSpans()), db);
  await client.query(
    `insert into otel_logs (id, project_id, trace_id, span_id, event_name, occurred_at, attributes,
       experiment_name)
     values (gen_random_uuid(), $1, $2, null, 'ratel.experiment.result', now(), '{}', 'tool-search')`,
    [P, "a".repeat(32)],
  );
  await loadOldRows(db);
  await assertSame(db, "spans", 2);
  await assertSame(db, "logs", 1);

  assert.equal(await tagExperimentTraces(P, ["a".repeat(32)], db), 1);
  await assertSame(db, "spans", 2);
  assert.deepEqual(
    await chValues(
      `SELECT ifNull(experiment_name, '') AS v FROM spans FINAL WHERE parent_span_id IS NULL`,
    ),
    ["tool-search"],
  );

  const reset = await resetSiteQuality(P, db);
  assert.deepEqual([reset.spans, reset.logs], [1, 1]);
  await assertSame(db, "spans", 2);
  await assertSame(db, "logs", 0);
});

test("task placement: a trace's task list is placed, moved and cleared", { skip }, async () => {
  const { client, db } = await setup();
  const id = uuid(41);
  await client.query(
    `insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status,
       started_at, ended_at, last_received_at)
     values ($1, $2, 's1', 'otlp:t9', 'otlp', 'otlp', 'closed', now(), now(), now())`,
    [id, P],
  );
  const place = (task: string | null) =>
    writeTaskPlacement(P, { window: WINDOW, placement: new Map([[id, task]]) }, db);

  assert.equal((await place("checkout")).set, 1);
  assert.deepEqual(await tasksOf(), { t9: ["checkout"] });
  await assertTasks(db);

  await place("refund");
  assert.deepEqual(await tasksOf(), { t9: ["refund"] });

  assert.equal((await place(null)).cleared, 1);
  assert.deepEqual(await tasksOf(), {});
  await assertTasks(db);
});

test("sandbox run tasks: the turn of a run gets its sandbox's task", { skip }, async () => {
  const { client, db } = await setup();
  const at = new Date(Date.now() - 60_000).toISOString();
  await client.query(
    `insert into sandboxes (id, project_id, name) values ($1, $2, 'support-demo')`,
    [uuid(900), P],
  );
  await client.query(
    `insert into sandbox_versions (id, project_id, sandbox_id, config, bundle_sha256, bundle_bytes, status)
     values ($1, $2, $3, '{}', 'x', 1, 'ready')`,
    [uuid(910), P, uuid(900)],
  );
  await client.query(
    `insert into sandbox_runs (id, project_id, version_id, run_input, status, token_hash, timeout_s,
       requested_by, trace_id, created_at)
     values ($1, $2, $3, '{}', 'completed', 'h1', 60, 'user_1', 'run1', $4)`,
    [uuid(1), P, uuid(910), at],
  );
  await client.query(
    `insert into trace_turns (id, project_id, session_id, turn_key, turn_source, lane, status,
       started_at, ended_at, last_received_at)
     values ($1, $2, 's1', 'otlp:run1', 'otlp', 'otlp', 'closed', $3, $3, $3)`,
    [uuid(101), P, at],
  );

  assert.equal(await linkRunTasks(db, new Date()), 1);
  assert.deepEqual(await tasksOf(), { run1: ["sandbox:support-demo"] });
  await assertTasks(db);
});

test("ledger rewrites: a rebuilt page keeps the task list, an orphaned turn clears it", {
  skip,
}, async () => {
  const { client, db } = await setup();
  const fixtures = [
    turn({ session: "s1", traceId: "tr-a", start: Date.now() - 60_000 }).end("search"),
  ];
  await seedLedger(client, db, fixtures);
  const [row] = (await client.query<{ id: string }>(`select id from trace_turns`)).rows;
  await writeTaskPlacement(P, { window: WINDOW, placement: new Map([[row!.id, "checkout"]]) }, db);
  assert.deepEqual(await tasksOf(), { "tr-a": ["checkout"] });

  // The build runs the page again: the turn's steps are written anew, its task stays.
  const page = { projectId: P, through: new Date().toISOString(), now: new Date() };
  await writeTurnPage({ ...page, turns: buildFixtureTurns(fixtures), orphanedTurnIds: [] }, db);
  assert.deepEqual(await tasksOf(), { "tr-a": ["checkout"] });

  // The next build finds the turn orphaned: its trace has no task left.
  await writeTurnPage({ ...page, turns: [], orphanedTurnIds: [row!.id] }, db);
  assert.deepEqual(await tasksOf(), {});
});

/** The spans below a run whose root names no session: a child names it, in an earlier or later export. */
const RUN_CHILDREN = [run.chat(run.SESSION), run.tool(run.SESSION), run.tool(null, 5)];
for (const [order, exports] of [
  ["the children first", [RUN_CHILDREN, [run.workflow()]]],
  ["the root first", [[run.workflow()], RUN_CHILDREN]],
] as const)
  test(`run sessions: a run that takes its session from a child, ${order}`, { skip }, async () => {
    const { client, db } = await setup();
    for (const [index, spans] of exports.entries()) {
      await run.send(db, [...spans]);
      await run.build(db);
      if (index > 0) continue;
      // A task on each turn of the first export: the second one moves the run to another session.
      const { rows } = await client.query<{ id: string }>(`select id from trace_turns`);
      const placement = new Map(rows.map((row) => [row.id, "checkout"]));
      await writeTaskPlacement(P, { window: WINDOW, placement }, db);
      assert.deepEqual(await tasksOf(), { [run.TRACE]: ["checkout"] });
    }
    await refreshTraceSummaries({ visibilityLagMs: 0 }, db);

    const turns = await selectRows<{ session_id: string }>(
      db,
      sqlRaw(`select session_id from trace_turns where project_id = '${P}'`),
    );
    assert.deepEqual(
      turns.map((row) => row.session_id),
      [run.SESSION],
    );
    await assertSame(db, "spans", 4);
    await assertSame(db, "traces", 1);
    // The run row is no tool call: its new session has no row in ClickHouse to change.
    await assertSame(db, "tool_calls", 2);
    await assertTasks(db);
    assert.deepEqual((await reconcile(ch.client, db, recentDays())).differences, []);

    // The backfill reads the settled rows: the same rows again.
    await loadOldRows(db);
    await assertSame(db, "spans", 4);
    await assertSame(db, "tool_calls", 2);
    await assertTasks(db);
  });

test("run sessions: two exports at once, with ClickHouse stopped, still settle", {
  skip,
}, async () => {
  const { db } = await setup();
  const back = await setClickHouseForWrites(ch.settings, "http://127.0.0.1:9");
  try {
    // Each export waits for its failed ClickHouse writes between its Postgres commit and its settle.
    await Promise.all([run.send(db, RUN_CHILDREN), run.send(db, [run.workflow()])]);
    await run.build(db);
  } finally {
    await back();
  }
  const turns = await selectRows<{ session_id: string }>(
    db,
    sqlRaw(`select session_id from trace_turns where project_id = '${P}'`),
  );
  assert.deepEqual(
    turns.map((row) => row.session_id),
    [run.SESSION],
  );
  assert.equal(await chCount("spans"), 0);
  await reconcile(ch.client, db, recentDays());
  await assertSame(db, "spans", 4);
  await assertSame(db, "tool_calls", 2);
});

// --- outage and backfill -------------------------------------------------------------------------

test("with ClickHouse stopped, ingest stores to Postgres; the reconcile repairs it afterwards", {
  skip,
}, async () => {
  const { db } = await setup();
  const back = await setClickHouseForWrites(ch.settings, "http://127.0.0.1:9");
  try {
    // Nothing listens there: each write fails, and the ingest goes on.
    await insertEventsWithMetrics(P, [modelCall("h1", "tr"), modelCall("h2", "tr2")], db);
    await insertOtelSpans(P, toOtelSpanRows(P, dimensionSpans()), db);
  } finally {
    await back();
  }
  assert.equal((await selectRows(db, sqlRaw(`select 1 from events`))).length, 2);
  assert.equal(await chCount("model_calls"), 0);

  const logged: Record<string, unknown>[] = [];
  const window = {
    ...recentDays(),
    log: (_: string, fields: Record<string, unknown>) => {
      logged.push(fields);
    },
  };
  const repaired = await reconcile(ch.client, db, window);
  assert.deepEqual(
    logged.map((fields) => [fields.table, fields.postgres, fields.clickhouse]).sort(),
    [
      ["model_calls", 2, 0],
      ["spans", 2, 0],
    ],
  );
  assert.equal(repaired.repaired, 2);
  await assertSame(db, "model_calls", 2);
  await assertSame(db, "spans", 2);
  assert.deepEqual((await reconcile(ch.client, db, window)).differences, []);
});

test("an update on a day the running backfill has done already reaches ClickHouse", {
  skip,
}, async () => {
  const { db } = await setup();
  const newest = Date.UTC(2026, 11, 4, 10);
  const older = Date.UTC(2026, 11, 2, 10);
  // The history: stored before the dual write, so only in Postgres.
  const back = await setClickHouseForWrites(ch.settings, null);
  try {
    await insertEventsWithMetrics(
      P,
      [modelCall("h1", "tr1", { at: newest }), modelCall("h2", "tr2", { at: older })],
      db,
    );
  } finally {
    await back();
  }
  assert.equal(await chCount("model_calls"), 0);
  await startBackfill(ch.client, db, P, Date.UTC(2026, 11, 4, 12));
  // The backfill does its newest day and stops.
  let ticks = 0;
  await runBackfills(ch.client, db, { timeBudgetMs: 1, now: () => (ticks++ < 2 ? 0 : 1) });
  assert.equal((await backfillState(db, P))?.nextDay, "2026-12-03");
  assert.equal(await chCount("model_calls"), 1);

  // A restate of the call of that day, while the backfill is still running.
  await createGenAiLogStore(() => db).restateCalls(P, [
    modelCall("h1", "tr1", { at: newest, model: "gpt-5" }),
  ]);
  await runBackfills(ch.client, db);
  assert.equal((await backfillState(db, P))?.nextDay, null);
  await assertSame(db, "model_calls", 2);
  assert.deepEqual(await chValues(`SELECT model AS v FROM model_calls FINAL`), ["gpt-4o", "gpt-5"]);
});

// --- helpers -------------------------------------------------------------------------------------

/**
 * Loads rows seeded with raw SQL (rows stored before a column existed) into ClickHouse with the
 * backfill, the way production loads old rows. Only seeds go through here, never a site's change.
 */
async function loadOldRows(db: Db): Promise<void> {
  await startBackfill(ch.client, db, P);
  await runBackfills(ch.client, db, { projectId: P });
  assert.equal((await backfillState(db, P))?.nextDay, null, "the backfill is done");
}

/**
 * The days the hourly reconcile compares, as a run after the rows settled: its clock is past the
 * time it waits for rows just received (`RECONCILE_SETTLE_MS`).
 */
const recentDays = () => ({
  from: dayOf(Date.now() - 86_400_000),
  to: dayOf(Date.now() + 86_400_000),
  projectIds: [P],
  log: () => {},
  now: () => Date.now() + RECONCILE_SETTLE_MS,
});

const WINDOW = { start: new Date(Date.UTC(2000, 0, 1)), end: new Date(Date.UTC(2100, 0, 1)) };

/** What each table compares: its key and the columns the sites change. */
const COMPARED: Record<string, { pg: string; ch: string }> = {
  spans: {
    pg: `select id::text as k, cost_usd::text as cost, attributes,
        coalesce(properties, '{}'::jsonb) as properties, session_id,
        end_user_id, agent_key, caller_agent_key, mcp_server, mcp_role, experiment_name,
        experiment_arm, experiment_role
      from otel_spans where project_id = '${P}'`,
    ch: `SELECT id AS k, toString(cost_usd) AS cost, attributes, properties, session_id,
        end_user_id, agent_key, caller_agent_key, mcp_server, mcp_role, experiment_name,
        experiment_arm, experiment_role
      FROM spans FINAL WHERE project_id = '${P}'`,
  },
  traces: {
    pg: `select trace_id as k, coalesce(properties, '{}'::jsonb) as properties, session_id, end_user_id
      from otel_trace_summaries where project_id = '${P}'`,
    ch: `SELECT trace_id AS k, properties, session_id, end_user_id
      FROM traces FINAL WHERE project_id = '${P}'`,
  },
  logs: {
    pg: `select id::text as k, experiment_name from otel_logs where project_id = '${P}'`,
    ch: `SELECT id AS k, experiment_name FROM logs FINAL WHERE project_id = '${P}'`,
  },
  tool_calls: {
    pg: `select id::text as k, tool_id as tool, trace_id, session_id from trace_events
      where project_id = '${P}' and type in ('invoke_end', 'invoke_error') and tool_id is not null`,
    ch: `SELECT id AS k, tool, trace_id, session_id FROM tool_calls FINAL WHERE project_id = '${P}'`,
  },
  model_calls: {
    pg: `select e.id::text as k, e.model, coalesce(m.cost_usd, e.cost_usd)::text as cost
      from events e left join event_metrics m on m.event_id = e.id where e.project_id = '${P}'`,
    ch: `SELECT id AS k, model, toString(cost_usd) AS cost FROM model_calls FINAL
      WHERE project_id = '${P}'`,
  },
};

async function assertSame(db: Db, table: keyof typeof COMPARED, count: number): Promise<void> {
  const query = COMPARED[table]!;
  const pg = normalize(await selectRows<Record<string, unknown>>(db, sqlRaw(query.pg)));
  const inCh = normalize(await chRows(query.ch));
  assert.equal(pg.length, count, `${table}: rows in Postgres`);
  assert.deepEqual(inCh, pg, `${table}: ClickHouse holds the changed columns of Postgres`);
}

/** The task lists of the traces as Postgres gives them (RQL's `tasks`) against ClickHouse. */
async function assertTasks(db: Db): Promise<void> {
  const pg = await selectRows<{ k: string; tasks: string[] }>(
    db,
    sqlRaw(`select substr(turn_key, 6) as k, array_agg(workflow_id order by workflow_id) as tasks
      from trace_turns where project_id = '${P}' and workflow_id is not null
        and turn_key like 'otlp:%' group by 1`),
  );
  assert.deepEqual(await tasksOf(), Object.fromEntries(pg.map((row) => [row.k, row.tasks])));
}

async function tasksOf(): Promise<Record<string, string[]>> {
  const rows = (await chRows(
    `SELECT trace_id, tasks FROM trace_tasks FINAL WHERE project_id = '${P}' ORDER BY trace_id`,
  )) as { trace_id: string; tasks: string[] }[];
  return Object.fromEntries(rows.map((row) => [row.trace_id, row.tasks]));
}

/** Rows as text, keyed and sorted: a map as ClickHouse stores it, a decimal without trailing zeros. */
function normalize(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return rows
    .map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [key, normalizeValue(value)] as const),
      ),
    )
    .sort((x, y) => String(x.k).localeCompare(String(y.k)));
}

function normalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .map(([key, entry]) => [key, typeof entry === "string" ? entry : JSON.stringify(entry)])
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
    );
  }
  const text = String(value);
  return /^-?\d+\.\d+$/.test(text) ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}

async function chRows(query: string): Promise<Record<string, unknown>[]> {
  const result = await ch.client.query({ query, format: "JSONEachRow" });
  return result.json();
}

async function chValues(query: string): Promise<string[]> {
  return (await chRows(query)).map((row) => String(row.v)).sort();
}

async function chCount(table: string): Promise<number> {
  const [row] = await chRows(`SELECT count() AS n FROM ${table} FINAL WHERE project_id = '${P}'`);
  return Number(row?.n ?? 0);
}

function sqlRaw(text: string) {
  return sql.raw(text);
}

async function setup(): Promise<{ client: PGlite; db: Db }> {
  for (const table of [
    "spans",
    "traces",
    "logs",
    "scores",
    "scorers",
    "model_calls",
    "tool_calls",
    "trace_tasks",
  ]) {
    await ch.client.command({ query: `TRUNCATE TABLE ${table}` });
  }
  return setupDb();
}

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function modelCall(
  hash: string,
  traceId: string,
  over: { model?: string; costUsd?: string | null; at?: number } = {},
) {
  const at = new Date(over.at ?? Date.now() - 60_000);
  const costUsd = over.costUsd === undefined ? "0.012000" : over.costUsd;
  return {
    event: {
      projectId: P,
      occurredAt: at,
      provider: "openai",
      model: over.model ?? "gpt-4o",
      inputTokens: 1_000_000,
      outputTokens: 0,
      costUsd,
      dedupeHash: hash,
      traceId,
      spanId: `${traceId}-s`,
    },
    metric: {
      eventTime: at,
      tokensByCategory: {
        skills: 0,
        tools: 0,
        history: 0,
        memory: 0,
        user_input: 0,
        unattributed: 0,
      },
      splits: { history_cached: 0, history_uncached: 0, tools_used: 0, tools_unused: 0 },
      toolsTotalCount: 0,
      toolsUsedCount: 0,
      inputTokens: 1_000_000,
      outputTokens: 0,
      costUsd,
      categorizerVersion: 1,
    },
  };
}

/** Two spans of one trace: a supervisor agent and the researcher it calls. */
function dimensionSpans(): DecodedSpan[] {
  const start = Date.now() - 60_000;
  const span = (spanId: string, name: string, parentSpanId: string | null): DecodedSpan => ({
    traceId: "a".repeat(32),
    spanId: spanId.repeat(16),
    parentSpanId,
    name: `invoke_agent ${name}`,
    kind: 1,
    startUnixMs: start,
    endUnixMs: start + 10,
    attributes: { "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": name },
    events: [],
    statusCode: 0,
    resourceAttributes: { "service.name": "pm-service" },
    scopeName: null,
  });
  return [span("1", "supervisor", null), span("2", "researcher", "1".repeat(16))];
}

/** An agent's root span with keys of the sender's own. */
function attributeExport() {
  const str = (key: string, value: string) => ({ key, value: { stringValue: value } });
  return {
    resourceSpans: [
      {
        resource: { attributes: [str("service.name", "search-app")] },
        scopeSpans: [
          {
            scope: { name: "search-app" },
            spans: [
              {
                traceId: "2f131929ea05fadfc05999420733677e",
                spanId: "7597819b5ba69f2e",
                name: "invoke_agent search",
                kind: 1,
                startTimeUnixNano: `${Date.now() - 60_000}000000`,
                endTimeUnixNano: `${Date.now() - 59_000}000000`,
                attributes: [
                  str("gen_ai.operation.name", "invoke_agent"),
                  str("shop.market", "it"),
                  { key: "shop.results.count", value: { intValue: "12" } },
                ],
                status: {},
              },
            ],
          },
        ],
      },
    ],
  };
}
