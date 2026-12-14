import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import "@/lib/ingest/trace-events/clickhouse-write";
import type { PGlite } from "@electric-sql/pglite";
import { buildFixtureTurns, fixtureRows, type TurnFixture } from "@/lib/ledger/test-support";
import { writeTurnPage } from "@/lib/ledger/turns/queries";
import { runBackfills, startBackfill } from "@/lib/platform/clickhouse/backfill";
import { withTelemetryReads } from "@/lib/platform/clickhouse/read-store";
import {
  CLICKHOUSE_SKIP,
  createTestClickHouse,
  setClickHouseForWrites,
  type TestClickHouse,
} from "@/lib/platform/clickhouse/test-support";
import type { CopyDb } from "@/lib/platform/clickhouse/write";
import { loadCallFacts } from "@/lib/readings/trace-signals/hallucinations/run-queries";
import {
  loadErrorMessages,
  loadRunEndings,
} from "@/lib/readings/trace-signals/outcomes/run-queries";
import {
  loadNextScopeReplies,
  loadOtlpSessionPrompts,
  loadSearchQueries,
  loadSessionMessages,
  loadTurnReplies,
} from "@/lib/readings/trace-signals/outcomes/text-queries";
import {
  loadAsks,
  loadEmptyEvents,
  loadTurnTraces,
} from "@/lib/readings/trace-signals/self-corrections/run-queries";
import { loadSetupCounts } from "@/lib/readings/trace-signals/setup-facts-query";
import {
  countFixesSince,
  loadExperimentSearches,
  loadSucceededTools,
} from "@/lib/readings/trace-signals/signals/analysis-context";
import { computeProjectTraceSignals } from "@/lib/readings/trace-signals/signals/compute-job";
import {
  type Db,
  jobDeps,
  PROJECT_ID,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import {
  loadLinkCandidates,
  loadRunTraces,
} from "@/lib/readings/trace-signals/signals/linked-runs-query";
import { loadOtelFacts } from "@/lib/readings/trace-signals/signals/otel-facts-query";
import { fresh, times } from "@/lib/readings/trace-signals/signals/test-fixtures";
import { loadAskSourcesByTurn } from "@/lib/readings/trace-signals/workflows/label-queries";

/**
 * The trace-signal readers read the same from ClickHouse as from Postgres (ADR-0025, RTL-2265):
 * each moved query of `trace_events`, and a whole trace-signal run (signals, outcomes,
 * self-corrections, hallucinations). Two PGlite databases hold the same fixture; the events of
 * one reach ClickHouse through the backfill, as in a deployment. Without `TEST_CLICKHOUSE_URL`
 * it skips.
 */

const skip = CLICKHOUSE_SKIP;
const NOW = new Date("2026-09-02T00:00:00Z");
const WINDOW = { start: new Date("2026-08-26T00:00:00Z"), end: NOW };
const RANGE = { from: WINDOW.start, to: WINDOW.end };

type Seeded = { client: PGlite; db: Db };
let pg: Seeded;
let other: Seeded;
let clickHouse: TestClickHouse;
let restore: () => Promise<void>;

const FIXTURES: TurnFixture[] = [
  ...times(30, (i) =>
    fresh({ turnId: `turn-${i}`, traceId: `rtrace-${i}`, endUser: i % 3 === 0 ? "u1" : null })
      .search(["create_task", "search_tasks"], { query: `find the task ${i}` })
      .invoke("search_tasks")
      .invoke(i % 2 === 0 ? "create_task" : "ghost_tool"),
  ),
  ...times(12, (i) =>
    fresh({ lane: "otlp", traceId: `otrace-${i}` })
      .invoke("lookup")
      .error("charge"),
  ),
  ...times(8, () => fresh().search(["find_task"]).invoke("find_task").search(["assign_task"])),
];

const uuid = (n: number) => `99999999-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

before(async () => {
  if (skip) return;
  pg = await seed();
  other = await seed();
  clickHouse = await createTestClickHouse();
  const copyDb = pg.db as unknown as CopyDb;
  await startBackfill(clickHouse.client, copyDb, PROJECT_ID);
  for (;;) {
    const run = await runBackfills(clickHouse.client, copyDb, { timeBudgetMs: 600_000 });
    if (run.days === 0) break;
  }
  restore = await setClickHouseForWrites(clickHouse.settings);
});

after(async () => {
  if (skip) return;
  await restore();
  await clickHouse.drop();
  await pg.client.close();
  await other.client.close();
});

/** A database with the fixture: the ledger, its events, and the events no turn holds. */
async function seed(): Promise<Seeded> {
  const seeded = await setupDb();
  const { rows } = fixtureRows(FIXTURES);
  for (const row of rows) {
    await seeded.client.query(
      `insert into trace_events (id, project_id, type, session_id, occurred_at, received_at,
         client_event_id, tool_id, query, trace_id, ingest_source, turn_id, end_user_id, payload)
       values ($1::uuid, $2, $3, $4, $5, $6, $1::text, $7, $8, $9, $10, $11, $12, '{}'::jsonb)`,
      [
        row.id,
        PROJECT_ID,
        row.type,
        row.sessionId,
        row.occurredAt?.toISOString() ?? null,
        row.receivedAt.toISOString(),
        row.toolId,
        row.query,
        row.traceId,
        row.ingestSource === "otlp" ? "otlp" : null,
        row.turnId,
        row.endUserId,
      ],
    );
  }
  await writeTurnPage(
    {
      projectId: PROJECT_ID,
      turns: buildFixtureTurns(FIXTURES),
      orphanedTurnIds: [],
      through: new Date(Math.max(...rows.map((r) => r.receivedAt.getTime()))).toISOString(),
      now: NOW,
    },
    seeded.db,
  );
  await sameTurnIds(seeded.client);
  await enrich(seeded.client, rows);
  return seeded;
}

/**
 * Turn ids from their turn keys, so both databases name each turn alike: a reading orders ties
 * by turn id, and the comparison of the runs then holds the same examples.
 */
async function sameTurnIds(client: PGlite): Promise<void> {
  const tables = (
    await client.query<{ table_name: string }>(
      `select table_name from information_schema.columns
        where table_schema = 'public' and column_name = 'turn_id' and data_type = 'uuid'`,
    )
  ).rows.map((row) => row.table_name);
  await client.exec(`
    set session_replication_role = replica;
    create temp table turn_ids as
      select id as old_id, md5(turn_key)::uuid as new_id from trace_turns;
    ${tables
      .map(
        (table) =>
          `update ${table} t set turn_id = m.new_id from turn_ids m where t.turn_id = m.old_id;`,
      )
      .join("\n")}
    update trace_turns t set id = m.new_id from turn_ids m where t.id = m.old_id;
    drop table turn_ids;
    set session_replication_role = default;`);
}

type Row = ReturnType<typeof fixtureRows>["rows"][number];

/** Payloads on the ledger's events, and the OTel and SDK events no turn is built from. */
async function enrich(client: PGlite, rows: readonly Row[]): Promise<void> {
  const ends = rows.filter((row) => row.type === "invoke_end" || row.type === "invoke_error");
  const payloads = [
    { result_empty: true, arg_hash: "h1", agent: "planner", has_session: true, root_tool: true },
    { result_empty: false, sent_arg_hash: "s1", arg_hash: "h2", has_session: true },
    { result_no_such_tool: true, requested_tool_id: "ghost" },
    { error: "boom from payload", menu: ["a"] },
    { root_tool: true, prompt: "imported ask" },
  ];
  for (const [index, row] of ends.entries()) {
    const payload = payloads[index % payloads.length];
    await client.query(
      `update trace_events set payload = $2::jsonb,
         error_message = case when type = 'invoke_error' then 'card declined' end,
         source_id = case when $3 then 'braintrust-import' end
       where id = $1`,
      [row.id, JSON.stringify(payload), index % 7 === 0],
    );
  }
  const insert = (n: number, fields: Record<string, unknown>) =>
    client.query(
      `insert into trace_events (id, project_id, type, session_id, occurred_at, received_at,
         client_event_id, trace_id, ingest_source, took_ms, input_tokens, output_tokens,
         error_message, turn_id, end_user_id, payload)
       values ($1::uuid, $2, $3, $4, $5::timestamptz, $5::timestamptz, $1::text, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb)`,
      [
        uuid(n),
        PROJECT_ID,
        fields.type,
        fields.session ?? null,
        fields.at,
        fields.trace ?? null,
        fields.source ?? null,
        fields.took ?? null,
        fields.input ?? null,
        fields.output ?? null,
        fields.error ?? null,
        fields.turnId ?? null,
        fields.user ?? null,
        JSON.stringify(fields.payload ?? {}),
      ],
    );
  let n = 0;
  for (const fixture of FIXTURES) {
    const startMs = fixture.rows()[0]?.occurredAt?.getTime();
    if (startMs === undefined) continue;
    const at = (offsetMs: number) => new Date(startMs + offsetMs).toISOString();
    const trace = fixture.traceId;
    if (fixture.lane === "runtime" && fixture.turnId) {
      const index = Number(fixture.turnId.slice("turn-".length));
      await insert(++n, {
        type: "turn_start",
        session: fixture.session,
        at: at(-500),
        trace,
        turnId: fixture.turnId,
        payload: {
          turn_id: fixture.turnId,
          ...(index % 4 === 3 ? {} : { user_message: `please do task ${index}` }),
        },
      });
      await insert(++n, {
        type: "otlp_model_call",
        session: fixture.session,
        at: at(200),
        trace,
        source: "otlp",
        took: 300 + index,
        input: 100 + index,
        output: index % 5 === 0 ? 0 : 20,
        error: index % 6 === 0 ? "rate limited" : null,
        payload: {
          model: "gpt-x",
          prompt: index % 4 === 1 ? "" : `ask ${index}`,
          menu: ["search_tasks", "create_task"],
          finish_reason: index % 5 === 0 ? "length" : "stop",
          ...(index % 8 === 0 ? { started_by: "system" } : {}),
        },
      });
      if (index % 5 === 0)
        await insert(++n, {
          type: "experiment_search",
          session: fixture.session,
          at: at(100),
          payload: { arm: "b" },
        });
    }
    if (fixture.lane === "otlp" && trace) {
      const index = Number(trace.slice("otrace-".length));
      await insert(++n, {
        type: "otlp_model_call",
        session: index % 2 === 0 ? trace : `osession-${index}`,
        at: at(-100),
        trace,
        source: "otlp",
        took: 900,
        input: 50,
        output: 10,
        user: index % 3 === 0 ? "u2" : null,
        payload: {
          model: "claude-x",
          prompt: `otel ask ${index}`,
          finish_reason: "stop",
          ...(index % 3 === 1 ? { menu: "not an array" } : { menu: ["lookup", "charge"] }),
        },
      });
      if (index % 2 === 1)
        await insert(++n, {
          type: "agent_run",
          session: trace,
          at: at(-200),
          trace,
          source: "otlp",
          payload: {
            prompt: `agent ask ${index}`,
            reported_outcome: index % 4 === 1 ? "failed" : "completed",
          },
        });
    }
  }
}

async function same<T>(read: () => Promise<T>): Promise<T> {
  const fromPg = await withTelemetryReads("postgres", read);
  const fromCh = await withTelemetryReads("clickhouse", read);
  assert.deepEqual(normal(fromCh), normal(fromPg));
  return fromPg;
}

/** Maps and sets as sorted lists, dates as text: what each store returns, compared by value. */
function normal(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Map) return normal([...value].sort(byKey));
  if (value instanceof Set) return normal([...value].sort());
  if (Array.isArray(value)) return value.map(normal);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normal(item)]));
  return value;
}

const byKey = (a: [unknown, unknown], b: [unknown, unknown]) =>
  String(a[0]).localeCompare(String(b[0]));

async function idsOf(query: string): Promise<string[]> {
  return (await pg.client.query<{ id: string }>(query)).rows.map((row) => row.id);
}

test("the event reads by id give the same rows from both stores", { skip }, async () => {
  const ends = await idsOf(
    `select id from trace_events where type in ('invoke_end', 'invoke_error') order by id`,
  );
  const searches = await idsOf(`select id from trace_events where type = 'search' order by id`);
  const all = [...ends, ...searches, uuid(999_999)];
  const facts = await same(() => loadCallFacts(PROJECT_ID, all, pg.db));
  assert.ok(facts.errors.size > 0 && facts.requested.size > 0 && facts.noSuchTool.size > 0);
  const errors = await same(() => loadErrorMessages(PROJECT_ID, all, pg.db));
  assert.ok(errors.size > 0);
  const empty = await same(() => loadEmptyEvents(PROJECT_ID, all, pg.db));
  assert.ok(empty.size > 0);
  const queries = await same(() => loadSearchQueries(PROJECT_ID, all, pg.db));
  assert.ok(queries.size > 0);
});

test("the session and trace reads give the same rows from both stores", { skip }, async () => {
  const sessions = FIXTURES.map((fixture) => fixture.session);
  const messages = await same(() => loadSessionMessages(PROJECT_ID, sessions, RANGE, pg.db));
  assert.ok(messages.length > 10);
  const prompts = await same(() =>
    loadOtlpSessionPrompts(PROJECT_ID, [...sessions, "otrace-0", "osession-1"], RANGE, pg.db),
  );
  assert.ok(prompts.length > 10);
  const traces = FIXTURES.flatMap((fixture) => (fixture.traceId ? [fixture.traceId] : []));
  const endings = await same(async () =>
    [...(await loadRunEndings(PROJECT_ID, [...traces, "none"], pg.db))].sort(byKey),
  );
  assert.ok(endings.length > 10);
  const asks = await same(() => loadAsks(PROJECT_ID, [...traces, "none"], pg.db));
  assert.ok(asks.size > 0);
});

test("the reads joined with the ledger give the same rows from both stores", { skip }, async () => {
  const turns = (
    await pg.client.query<{
      id: string;
      lane: "runtime" | "otlp";
      turn_key: string;
      session_id: string;
    }>(`select id, lane, turn_key, session_id from trace_turns order by turn_key`)
  ).rows;
  const ids = turns.map((turn) => turn.id);
  const runTraces = await same(() => loadRunTraces(PROJECT_ID, ids, pg.db));
  assert.ok(runTraces.size > 10);
  await same(() =>
    loadTurnTraces(
      PROJECT_ID,
      turns.map((turn) => ({ id: turn.id, lane: turn.lane, turnKey: turn.turn_key })),
      pg.db,
    ),
  );
  const asks = await same(() => loadAskSourcesByTurn(PROJECT_ID, ids, pg.db));
  const sources = new Set([...asks.values()].map((ask) => ask.source));
  assert.deepEqual([...sources].sort(), ["prompt", "search", "user_message"]);
  const steps = (
    await pg.client.query<{ turn_id: string; trace_event_id: string }>(
      `select turn_id, trace_event_id from trace_turn_steps order by turn_id, ordinal`,
    )
  ).rows;
  const stepsOf = (turnId: string) =>
    steps.filter((step) => step.turn_id === turnId).map((step) => step.trace_event_id);
  const byTurn = turns.map((turn) => [turn.id, stepsOf(turn.id)] as const);
  await same(() => loadTurnReplies(PROJECT_ID, byTurn, pg.db));
  const scoped = await same(() =>
    loadNextScopeReplies(
      PROJECT_ID,
      turns.map((turn) => [turn.id, turn.session_id, stepsOf(turn.id)] as const),
      pg.db,
    ),
  );
  assert.ok(scoped.size > 0);
  const succeeded = await same(() =>
    loadSucceededTools(
      PROJECT_ID,
      ["search_tasks", "create_task", "ghost_tool", "lookup", "find_task"],
      { windowStart: WINDOW.start, windowEnd: WINDOW.end },
      pg.db,
    ),
  );
  assert.ok(succeeded.size > 0);
});

test("the window reads give the same rows from both stores", { skip }, async () => {
  const facts = await same(() =>
    loadOtelFacts(PROJECT_ID, WINDOW, pg.db, 50_000, { runFacts: true, emitterArgHash: true }),
  );
  assert.ok(facts);
  await same(() => loadOtelFacts(PROJECT_ID, WINDOW, pg.db, 7));
  const counts = await same(() => loadSetupCounts(PROJECT_ID, WINDOW, pg.db));
  assert.ok(counts.otel.toolRows > 0 && counts.otel.modelCalls > 0 && counts.sdk.events > 0);
  assert.ok((counts.otel.braintrustImportRows ?? 0) > 0 && counts.sdk.userMessages > 0);
  const experiments = await same(() => loadExperimentSearches(PROJECT_ID, RANGE, pg.db));
  assert.ok(experiments.size > 0);
  const fixes = await same(() =>
    countFixesSince(PROJECT_ID, WINDOW.start, ["user_messages", "turn_ids"], pg.db),
  );
  assert.ok((fixes.user_messages ?? 0) > 0);
  const turns = (
    await pg.client.query<{
      lane: "runtime" | "otlp";
      session_id: string;
      started_at: Date;
      ended_at: Date;
    }>(`select lane, session_id, started_at, ended_at from trace_turns`)
  ).rows.map((row) => ({
    lane: row.lane,
    sessionId: row.session_id,
    startedAt: new Date(row.started_at),
    endedAt: new Date(row.ended_at),
  }));
  const candidates = await same(() =>
    loadLinkCandidates(PROJECT_ID, turns, pg.db, 5_000, ["otrace-1", "otrace-2"]),
  );
  assert.ok(candidates.length > 10);
  await same(() => loadLinkCandidates(PROJECT_ID, turns, pg.db, 5));
});

test("a trace-signal run gives the same results with the events only in ClickHouse", {
  skip,
}, async () => {
  const fromPg = await withTelemetryReads("postgres", () => runSignals(pg));
  // The second database keeps its ledger but not its events: they are only in ClickHouse.
  await other.client.exec(`
    set session_replication_role = replica;
    delete from trace_event_hits;
    delete from trace_events;
    set session_replication_role = default;`);
  const fromCh = await withTelemetryReads("clickhouse", () => runSignals(other));
  assert.ok(fromPg.signals.length > 0, "the fixture opens signals");
  assert.ok(fromPg.outcomes.length > 0, "the fixture reads outcomes");
  assert.deepEqual(fromCh, fromPg);
});

/**
 * A full reading of the fixture on one database, and what it stored: the run, its signals, and
 * the outcome, self-correction and hallucination rows. Ids and write times are left out; turn
 * ids are named by their turn key, the same on both databases.
 */
async function runSignals(seeded: Seeded) {
  await computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "first_build" },
    jobDeps(seeded.db, new Date(NOW.getTime() - 60_000)),
  );
  const result = await computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "full_reading" },
    jobDeps(seeded.db, NOW),
  );
  assert.equal(result.outcome, "completed");
  const keys = new Map(
    (
      await seeded.client.query<{ id: string; turn_key: string }>(
        `select id, turn_key from trace_turns`,
      )
    ).rows.map((row) => [row.id, row.turn_key]),
  );
  const dump = async (table: string, order: string) => {
    const rows = (
      await seeded.client.query<{ row: Record<string, unknown> }>(
        `select to_jsonb(t) - array['id', 'run_id', 'last_run_id', 'created_at', 'updated_at', 'computed_at',
           'first_seen_at', 'last_seen_at', 'started_at', 'finished_at', 'read_at'] as row
         from ${table} t order by ${order}`,
      )
    ).rows.map((row) => row.row);
    let text = JSON.stringify(rows);
    for (const [id, key] of keys) text = text.replaceAll(id, `turn:${key}`);
    return (JSON.parse(text) as Record<string, unknown>[]).sort((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b)),
    );
  };
  return {
    runs: await dump("trace_signal_runs", "trigger"),
    signals: await dump("trace_signals", "kind, subject_key"),
    outcomes: await dump("trace_turn_outcomes", "turn_id"),
    sessions: await dump("trace_session_outcomes", "session_id"),
    corrections: await dump("trace_self_corrections", "turn_id"),
    hallucinations: await dump("trace_hallucinations", "turn_id"),
  };
}
