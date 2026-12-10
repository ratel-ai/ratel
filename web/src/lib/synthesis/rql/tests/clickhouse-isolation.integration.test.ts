import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { openClickHouse } from "@/lib/platform/clickhouse/client";
import { CLICKHOUSE_SKIP } from "@/lib/platform/clickhouse/test-support";
import { createClickHouseRqlExecutor } from "../adapters/clickhouse-executor";
import { RQL_PROJECT_KEY_SETTING, RQL_PROJECT_SETTING, rqlProjectKey } from "../clickhouse/access";
import { migrateRqlClickHouse } from "../clickhouse/migrate";
import { compileRql } from "../compile";
import { RQL_TABLES } from "../domain/catalog";
import { clickHouseErrorKind, printClickHouse } from "../domain/dialect/clickhouse";
import { createRqlGate, type RqlRunResult, runRql } from "../run";
import {
  clickHouseTime,
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "./clickhouse-support";

/**
 * Wall 2 of RQL on ClickHouse, the database alone: the user of RQL reads one project per query,
 * never writes, never sets another setting, and reads nothing but the views and their tables.
 * Then each view: every RQL table runs, and a lookup is joined only for a column that names it.
 * Skips without `TEST_CLICKHOUSE_URL`.
 */

const NOW = new Date();
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
let ch: RqlTestClickHouse;

before(async () => {
  if (CLICKHOUSE_SKIP) return;
  ch = await createRqlTestClickHouse();
  const at = (hoursAgo: number) => clickHouseTime(NOW, hoursAgo);
  await ch.insert("traces", [
    {
      project_id: A,
      trace_id: "a1",
      started_at: at(1),
      updated_at: at(1),
      tools: ["search"],
      models: ["m"],
      session_id: "s",
      end_user_id: "u",
      cost_usd: 0.5,
    },
    { project_id: A, trace_id: "a2", started_at: at(2), updated_at: at(2) },
    { project_id: B, trace_id: "b1", started_at: at(1), updated_at: at(1), session_id: "s" },
  ]);
  const span = (project: string, trace: string, span_id: string, span_class: string) => ({
    project_id: project,
    trace_id: trace,
    span_id,
    span_class,
    started_at: at(1),
    ended_at: at(1),
    received_at: at(1),
  });
  await ch.insert("spans", [
    span(A, "a1", "llm", "llm_call"),
    span(A, "a1", "tool", "tool"),
    span(B, "b1", "llm", "llm_call"),
  ]);
  await ch.insert("model_calls", [
    {
      project_id: A,
      dedupe_hash: "h1",
      id: "e1",
      trace_id: "a1",
      span_id: "llm",
      occurred_at: at(1),
      received_at: at(1),
      cache_write_tokens: 7,
      finish_reason: "stop",
    },
    // A later call of the same span: the first one by arrival gives the value.
    {
      project_id: A,
      dedupe_hash: "h2",
      id: "e2",
      trace_id: "a1",
      span_id: "llm",
      occurred_at: at(1),
      received_at: at(0.5),
      cache_write_tokens: 9,
      finish_reason: "length",
    },
  ]);
  await ch.insert("trace_tasks", [
    {
      project_id: A,
      trace_id: "a1",
      tasks: ["task-1"],
      trace_started_at: at(1),
      updated_at: at(1),
    },
  ]);
  await ch.insert("scorers", [
    {
      project_id: A,
      scorer_id: "sc",
      name: "helpful",
      kind: "check",
      created_at: at(1),
      updated_at: at(1),
    },
    {
      project_id: B,
      scorer_id: "sc",
      name: "of b",
      kind: "check",
      created_at: at(1),
      updated_at: at(1),
    },
  ]);
  await ch.insert("scores", [
    {
      project_id: A,
      scorer_id: "sc",
      trace_id: "a1",
      value: 1,
      trace_started_at: at(1),
      scored_at: at(1),
    },
  ]);
});

after(async () => {
  if (!CLICKHOUSE_SKIP) await ch.drop();
});

/** Raw SQL as the user of RQL, with the settings given (none by default). */
async function raw(sql: string, settings: Record<string, string> = {}): Promise<unknown[][]> {
  const result = await ch.rql.query({
    query: sql,
    format: "JSONCompactEachRow",
    clickhouse_settings: settings as Record<string, string>,
  });
  return result.json<unknown[]>();
}

function projectSettings(project: string): Record<string, string> {
  return {
    [RQL_PROJECT_SETTING]: project,
    [RQL_PROJECT_KEY_SETTING]: rqlProjectKey(ch.password, project),
  };
}

async function run(text: string, project = A): Promise<RqlRunResult> {
  const compiled = await compileRql(text, { now: NOW, properties: "any" });
  assert.ok(compiled.ok, JSON.stringify(compiled));
  return runRql(
    compiled,
    { projectId: project },
    {
      executor: ch.executor,
      gate: createRqlGate(),
      observe: async () => {},
      organizationOf: async () => "org",
    },
  );
}

const skip = { skip: CLICKHOUSE_SKIP };

test("a query reads the rows of its project only", skip, async () => {
  const result = await run("select trace_id from traces order by trace_id");
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.rows, [["a1"], ["a2"]]);
});

test("the views alone isolate projects: raw SQL with no project filter", skip, async () => {
  for (const view of ["events", "traces", "scores", "sessions", "users", "prompts", "tool_calls"]) {
    const rows = await raw(`SELECT * FROM ${ch.rqlDatabase}.${view}`, projectSettings(A));
    assert.ok(!JSON.stringify(rows).includes("b1"), `${view} has no row of B`);
  }
  const rows = await raw(`SELECT trace_id FROM ${ch.rqlDatabase}.traces`, projectSettings(B));
  assert.deepEqual(rows, [["b1"]]);
});

test("a query without the project setting fails", skip, async () => {
  await assert.rejects(
    raw(`SELECT count() FROM ${ch.rqlDatabase}.traces`),
    /UNKNOWN_SETTING|Unknown setting/,
  );
});

test("a project without its key reads no row", skip, async () => {
  const rows = await raw(`SELECT trace_id FROM ${ch.rqlDatabase}.traces`, {
    [RQL_PROJECT_SETTING]: B,
    [RQL_PROJECT_KEY_SETTING]: rqlProjectKey(ch.password, A),
  });
  assert.deepEqual(rows, []);
  const forged = await raw(`SELECT trace_id FROM ${ch.rqlDatabase}.traces`, {
    [RQL_PROJECT_SETTING]: B,
    [RQL_PROJECT_KEY_SETTING]: rqlProjectKey("another password", B),
  });
  assert.deepEqual(forged, []);
});

test("a query that names another project in its own SETTINGS reads no row", skip, async () => {
  const rows = await raw(
    `SELECT trace_id FROM ${ch.rqlDatabase}.traces SETTINGS ${RQL_PROJECT_SETTING} = '${B}'`,
    projectSettings(A),
  );
  assert.deepEqual(rows, []);
});

test("the user of RQL cannot write", skip, async () => {
  for (const sql of [
    `INSERT INTO ${ch.telemetry.database}.traces (project_id, trace_id) VALUES ('${A}', 'x')`,
    `ALTER TABLE ${ch.telemetry.database}.traces DELETE WHERE 1`,
    `CREATE TABLE ${ch.rqlDatabase}.x (a Int8) ENGINE = Memory`,
    `DROP VIEW ${ch.rqlDatabase}.traces`,
  ]) {
    await assert.rejects(
      ch.rql.command({ query: sql, clickhouse_settings: projectSettings(A) }),
      (error: unknown) => {
        assert.ok(
          ["read_only", "permission"].includes(clickHouseErrorKind(error)),
          `${sql}: ${String(error)}`,
        );
        return true;
      },
    );
  }
});

test("the user of RQL cannot set another setting", skip, async () => {
  for (const settings of <Record<string, string>[]>[
    { max_execution_time: "100" },
    { readonly: "0" },
    { prefer_column_name_to_alias: "0" },
    { SQL_other: "1" },
  ]) {
    await assert.rejects(
      raw("SELECT 1", { ...projectSettings(A), ...settings }),
      (error: unknown) => {
        assert.equal(clickHouseErrorKind(error), "read_only", String(error));
        return true;
      },
    );
  }
  await assert.rejects(
    raw("SELECT 1 SETTINGS max_execution_time = 100", projectSettings(A)),
    (error: unknown) => clickHouseErrorKind(error) === "read_only",
  );
});

test("the user of RQL reads nothing but the views and their tables", skip, async () => {
  for (const sql of [
    `SELECT count() FROM ${ch.telemetry.database}.logs`,
    `SELECT count() FROM ${ch.telemetry.database}.ratel_migrations`,
    // System tables a fresh server always has: `system.query_log` exists only after the first
    // flush of the log, so a fresh container answers UNKNOWN_TABLE and not a denial.
    "SELECT count() FROM system.users",
    "SELECT count() FROM system.settings_profiles",
    "SELECT count() FROM system.processes",
  ]) {
    await assert.rejects(raw(sql, projectSettings(A)), (error: unknown) => {
      assert.equal(clickHouseErrorKind(error), "permission", `${sql}: ${String(error)}`);
      return true;
    });
  }
  // A table under a view: its row policy keeps the project.
  const rows = await raw(
    `SELECT DISTINCT project_id FROM ${ch.telemetry.database}.traces`,
    projectSettings(A),
  );
  assert.deepEqual(rows, [[A]]);
});

test("through the executor, a wrong project key reads no row", skip, async () => {
  const readOnly = await run("select trace_id from traces");
  assert.ok(readOnly.ok);
  const wrong = createClickHouseRqlExecutor({
    client: ch.rql,
    password: "not the password",
    database: ch.rqlDatabase,
  });
  const compiled = await compileRql("select count(*) from traces", { now: NOW });
  assert.ok(compiled.ok);
  const none = await runRql(
    compiled,
    { projectId: A },
    {
      executor: wrong,
      gate: createRqlGate(),
      observe: async () => {},
      organizationOf: async () => "o",
    },
  );
  assert.ok(none.ok);
  assert.deepEqual(none.rows, [[0]], "a wrong key reads no row");
});

test("a wrong login is rql_unavailable", skip, async () => {
  const client = await openClickHouse(
    { ...ch.telemetry.settings, user: ch.user, password: "wrong" },
    { database: ch.rqlDatabase },
  );
  try {
    const compiled = await compileRql("select count(*) from traces", { now: NOW });
    assert.ok(compiled.ok);
    const result = await runRql(
      compiled,
      { projectId: A },
      {
        executor: createClickHouseRqlExecutor({
          client,
          password: "wrong",
          database: ch.rqlDatabase,
        }),
        gate: createRqlGate(),
        observe: async () => {},
        organizationOf: async () => "o",
      },
    );
    assert.equal(!result.ok && result.error.code, "rql_unavailable", JSON.stringify(result));
  } finally {
    await client.close();
  }
});

for (const table of RQL_TABLES)
  test(`every column of ${table.name} reads on ClickHouse`, skip, async () => {
    const result = await run(`select * from ${table.name}`);
    assert.ok(result.ok, JSON.stringify(result));
    assert.ok(!JSON.stringify(result.rows).includes("b1"));
  });

test("events joins a lookup only for a column that names it", skip, async () => {
  const compiled = await compileRql("select span_id, model from events", { now: NOW });
  assert.ok(compiled.ok && compiled.query);
  assert.ok(!printClickHouse(compiled.query, 10).sql.includes("lookup_"));
  const tools = await compileRql("select span_id from events where contains(tools, 'x')", {
    now: NOW,
  });
  assert.ok(tools.ok && tools.query);
  const sql = printClickHouse(tools.query, 10).sql;
  assert.ok(sql.includes("lookup_trace_tools") && !sql.includes("lookup_llm_calls"), sql);
});

test("the lookups give the values of the Postgres views", skip, async () => {
  const events = await run(
    "select span_id, tools, tasks, cache_write_tokens, finish_reason from events order by span_id",
  );
  assert.ok(events.ok, JSON.stringify(events));
  assert.deepEqual(events.rows, [
    ["llm", ["search"], ["task-1"], 7, "stop"],
    // Not a model call: no cache write tokens and no finish reason, as in Postgres.
    ["tool", ["search"], ["task-1"], null, null],
  ]);
  const traces = await run("select trace_id, tasks from traces order by trace_id");
  assert.ok(traces.ok);
  assert.deepEqual(traces.rows, [
    ["a1", ["task-1"]],
    ["a2", []],
  ]);
  const scores = await run(
    "select scorer, scorer_kind, session_id, models, trace_cost_usd from scores",
  );
  assert.ok(scores.ok, JSON.stringify(scores));
  assert.deepEqual(scores.rows, [["helpful", "check", "s", ["m"], 0.5]]);
});

test("migrating again keeps the views, the user and its wall", skip, async () => {
  const settings = { ...ch.telemetry.settings, rqlUser: ch.user, rqlPassword: ch.password };
  assert.deepEqual(
    await migrateRqlClickHouse({ settings, rqlDatabase: ch.rqlDatabase, log: () => undefined }),
    [],
  );
  const result = await run("select trace_id from traces order by trace_id");
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.rows, [["a1"], ["a2"]]);
});
