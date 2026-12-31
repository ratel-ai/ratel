import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { DispatchSuccess } from "@/lib/mcp/dispatch";
import { assembleOperations } from "@/lib/mcp/operations";
import { DAY_MS } from "@/lib/mcp/windows";
import { metricSeams } from "@/lib/synthesis/metrics/query";
import { warmParser } from "@/lib/synthesis/rql/adapters/pgsql-ast-parser";
import {
  describeRqlSchema,
  RQL_LIMITS,
  RQL_VERSION,
  SAFE_ATTRIBUTE_KEYS,
} from "@/lib/synthesis/rql/compile";
import { createRqlGate, type RqlGate } from "@/lib/synthesis/rql/domain/gate";
import type { RqlExecution } from "@/lib/synthesis/rql/ports/executor";
import { sqlQueryRunner } from "@/lib/synthesis/rql/query";
import { dashboardReadOperations, EXAMPLES } from "./dashboards";
import { rqlOperations } from "./rql";
import {
  insertTrace,
  type Monitoring,
  monitoring,
  NOW,
  OTHER,
  PROJECT,
  personAuth,
} from "./test-support";

const MISSING = "44444444-4444-4444-8444-444444444444";
const FAST = "a".repeat(32);
const SLOW = "b".repeat(32);
const TRACES = "select trace_id, duration_ms, has_error from traces order by trace_id";
const SQL_QUERY = { version: 1, kind: "sql", text: TRACES, rqlVersion: RQL_VERSION };
const CALLS: [string, object][] = [
  ["describe_rql_schema", {}],
  ["run_rql", { text: TRACES }],
];

interface Table {
  summary: string;
  columns: { name: string; type: string }[];
  rows: unknown[][];
  truncated: boolean;
}

let m: Monitoring;

before(async () => {
  // The parse workers load first: a compile then takes no start.
  await warmParser();
  m = await monitoring((deps) => [...rqlOperations(deps), ...dashboardReadOperations(deps)]);
  await insertTrace(m.client, FAST, 80);
  await insertTrace(m.client, SLOW, 120, true);
});
after(() => m.client.close());

test("describe_rql_schema gives the language: tables, columns, functions, limits and examples", async () => {
  const { safeAttributeKeys, ...data } = await m.data("describe_rql_schema");
  assert.deepEqual(safeAttributeKeys, SAFE_ATTRIBUTE_KEYS);
  // The project has no trace property yet.
  assert.deepEqual(data, describeRqlSchema({ indexed: [], detected: [] }));
  assert.deepEqual(
    (data.tables as { name: string }[]).map(({ name }) => name),
    ["events", "traces", "scores", "sessions", "users", "prompts", "tool_calls"],
  );
});

test("run_rql gives the table: a summary first, then the columns, the rows and the cut", async () => {
  const result = (await m.call("run_rql", { text: TRACES })) as DispatchSuccess;
  assert.ok(result.ok, JSON.stringify(result));
  const data = result.data as Table;
  assert.equal(Object.keys(data)[0], "summary");
  assert.match(data.summary, /^2 rows of 3 columns: trace_id, duration_ms, has_error\./);
  assert.deepEqual(data.columns, [
    { name: "trace_id", type: "text" },
    { name: "duration_ms", type: "number" },
    { name: "has_error", type: "boolean" },
  ]);
  assert.deepEqual(data.rows, [
    [FAST, 80, false],
    [SLOW, 120, true],
  ]);
  assert.equal(data.truncated, false);
  assert.equal(result.truncated, undefined);
  // The default window is the one of RQL: the last 24 hours.
  assert.deepEqual(result.window, {
    since: new Date(NOW.getTime() - DAY_MS).toISOString(),
    until: NOW.toISOString(),
  });
});

test("query_monitoring gives kind sql the default window of RQL, as run_rql", async () => {
  const sql = (await m.call("query_monitoring", { query: SQL_QUERY })) as DispatchSuccess;
  const rql = (await m.call("run_rql", { text: TRACES })) as DispatchSuccess;
  assert.ok(sql.ok && rql.ok);
  assert.deepEqual(sql.window, rql.window);
  assert.deepEqual(sql.window, {
    since: new Date(NOW.getTime() - RQL_LIMITS.defaultWindowHours * 3_600_000).toISOString(),
    until: NOW.toISOString(),
  });
});

test("run_rql refuses the hostile queries of the review with a code and a fix", async () => {
  const columns = Array.from({ length: RQL_LIMITS.maxSelectItems + 1 }, () => "attributes");
  const cases: [string, RegExp][] = [
    [`select ${columns.join(", ")} from events limit 1000`, /too_many_columns/],
    [`select 1 from traces${";".repeat(3000)}`, /multiple_statements/],
    [`select trace_id from traces group by 1${",1".repeat(500)}`, /too_many_items/],
    [`select count(*) from traces where ${"not ".repeat(900)}true`, /syntax_error/],
  ];
  for (const [text, reason] of cases) {
    const result = await m.call("run_rql", { text });
    assert.ok(!result.ok, text.slice(0, 60));
    assert.match(result.reason ?? "", reason);
    assert.ok(result.fix);
  }
  const long = await m.call("run_rql", { text: `select '${"a".repeat(RQL_LIMITS.maxTextChars)}'` });
  assert.ok(!long.ok);
  assert.match(JSON.stringify(long), /4000|4,000/);
});

// The timeout only ends a run that broke the gates (a step then waits for ever); a pass takes no time.
test("run_rql stops at 2 parallel queries of a project, and a console read keeps its own 4", {
  timeout: 60_000,
}, async () => {
  const seam = metricSeams.sql;
  const runs: RqlExecution[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // Each step waits for what it expects to have happened, never for a time: a query compiles in a
  // worker thread, which takes long on a busy machine.
  const waiters: (() => void)[] = [];
  const changed = () => {
    for (const wake of waiters.splice(0)) wake();
  };
  const until = async (done: () => boolean) => {
    while (!done()) await new Promise<void>((resolve) => waiters.push(resolve));
  };
  const agent = watchedGate(RQL_LIMITS.parallelQueriesPerProject, changed);
  const console = watchedGate(RQL_LIMITS.parallelConsoleQueriesPerProject, changed);
  // Gates of the same caps as the process's, watched, on an executor that holds each query until the release.
  metricSeams.sql = sqlQueryRunner({
    agentGate: agent.gate,
    run: {
      gate: console.gate,
      executor: {
        execute: async (run) => {
          runs.push(run);
          changed();
          await held;
          return [["t", 1, false]];
        },
      },
      observe: async () => {},
    },
  });
  try {
    const agentCalls = Array.from({ length: RQL_LIMITS.parallelQueriesPerProject + 1 }, () =>
      m.call("run_rql", { text: TRACES }),
    );
    await until(
      () =>
        agent.asked() === RQL_LIMITS.parallelQueriesPerProject + 1 &&
        runs.length === RQL_LIMITS.parallelQueriesPerProject,
    );
    assert.equal(agent.granted(), RQL_LIMITS.parallelQueriesPerProject, "the third run_rql waits");
    // A console read of the same project is not behind the agent's places.
    const consoleCalls = Array.from(
      { length: RQL_LIMITS.parallelConsoleQueriesPerProject + 1 },
      () => m.call("query_monitoring", { query: SQL_QUERY }),
    );
    await until(
      () =>
        console.asked() === RQL_LIMITS.parallelConsoleQueriesPerProject + 1 &&
        runs.length ===
          RQL_LIMITS.parallelQueriesPerProject + RQL_LIMITS.parallelConsoleQueriesPerProject,
    );
    assert.equal(
      console.granted(),
      RQL_LIMITS.parallelConsoleQueriesPerProject,
      "the fifth console read waits",
    );
    assert.equal(agent.granted(), RQL_LIMITS.parallelQueriesPerProject);
    release();
    for (const result of await Promise.all([...agentCalls, ...consoleCalls])) {
      assert.ok(result.ok, JSON.stringify(result));
    }
  } finally {
    release();
    metricSeams.sql = seam;
  }
});

/** A gate of `max` places that counts the queries that asked for a place and those that got one. */
function watchedGate(max: number, changed: () => void) {
  const inner = createRqlGate(max);
  let asked = 0;
  let granted = 0;
  const gate: RqlGate = {
    enter: (projectId) => inner.enter(projectId),
    async wait(projectId, waitMs) {
      asked += 1;
      changed();
      const leave = await inner.wait(projectId, waitMs);
      if (leave) granted += 1;
      changed();
      return leave;
    },
  };
  return { gate, asked: () => asked, granted: () => granted };
}

test("run_rql reads the window it is given, and refuses a window over the most RQL reads", async () => {
  const before = await m.data<Table>("run_rql", {
    text: TRACES,
    until: new Date(NOW.getTime() - 2 * 3_600_000).toISOString(),
  });
  assert.deepEqual(before.rows, []);
  assert.match(before.summary, /^No row\./);

  // Also past the longest window of the console: the error names the limit of this tool.
  for (const days of [31, 90, 400]) {
    const wide = await m.call("run_rql", {
      text: TRACES,
      since: new Date(NOW.getTime() - days * DAY_MS).toISOString(),
    });
    assert.ok(!wide.ok);
    assert.match(wide.message, /longer than 30 days/);
    assert.match(JSON.stringify(wide), /at most 30 days/);
    assert.doesNotMatch(JSON.stringify(wide), /372/);
  }
});

test("run_rql reads a window that started 30 days before the agent read the time", async () => {
  const since = new Date(NOW.getTime() - RQL_LIMITS.maxWindowDays * DAY_MS - 45_000).toISOString();
  const result = (await m.call("run_rql", { text: TRACES, since })) as DispatchSuccess;
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal((result.data as Table).rows.length, 2);
  // The whole window is read, and the result says it: nothing is cut.
  assert.deepEqual(result.window, { since, until: NOW.toISOString() });
});

test("run_rql does not call a result cut when only the query's own LIMIT stopped it", async () => {
  const result = (await m.call("run_rql", {
    text: "select trace_id from traces order by trace_id limit 1",
  })) as DispatchSuccess;
  assert.ok(result.ok);
  assert.equal((result.data as Table).rows.length, 1);
  assert.equal((result.data as Table).truncated, false);
  assert.ok(!result.truncated);
  assert.doesNotMatch((result.data as Table).summary, /Truncated/);
});

test("an RQL error reaches the agent as RQL wrote it: the code, the message and the fix", async () => {
  const unknown = await m.call("run_rql", { text: "select trace_idd from traces" });
  assert.ok(!unknown.ok);
  assert.equal(unknown.error, "invalid_params");
  assert.equal(unknown.reason, "unknown_column");
  assert.match(unknown.message, /trace_idd/);
  assert.match(unknown.fix ?? "", /trace_id/);

  const join = await m.call("run_rql", {
    text: "select t.trace_id from traces t join events e on e.trace_id = t.trace_id",
  });
  assert.ok(!join.ok);
  assert.equal(join.reason, "join");
  assert.ok(join.fix);

  const newer = await m.call("run_rql", { text: TRACES, rqlVersion: RQL_VERSION + 1 });
  assert.ok(!newer.ok);
  assert.equal(newer.reason, "rql_version");
});

test("each RQL tool with and without access to the project", async () => {
  for (const [id, params] of CALLS) {
    const member = await m.call(id, { ...params, projectId: PROJECT }, personAuth("member"));
    assert.ok(member.ok, id);
    const other = await m.call(id, { ...params, projectId: OTHER });
    assert.equal(!other.ok && other.error, "forbidden", id);
    const stranger = await m.call(
      id,
      { ...params, projectId: PROJECT },
      personAuth("admin", MISSING),
    );
    assert.equal(!stranger.ok && stranger.error, "not_found", id);
  }
});

test("the RQL, Ask in words and template tools are listed", () => {
  const ids = assembleOperations().map(({ id }) => id);
  for (const id of [
    "describe_rql_schema",
    "run_rql",
    "draft_widgets",
    "suggest_prompts",
    "list_dashboard_templates",
  ])
    assert.ok(ids.includes(id), id);
});

test("query_monitoring runs a query of kind sql, and gives its table", async () => {
  const data = await m.data<{ summary: string; result: Table }>("query_monitoring", {
    query: SQL_QUERY,
  });
  assert.match(data.summary, /^2 rows of 3 columns/);
  assert.deepEqual(data.result, {
    kind: "sql",
    columns: [
      { name: "trace_id", type: "text" },
      { name: "duration_ms", type: "number" },
      { name: "has_error", type: "boolean" },
    ],
    rows: [
      [FAST, 80, false],
      [SLOW, 120, true],
    ],
    truncated: false,
  });
  // Its errors are the ones of RQL too.
  const wrong = await m.call("query_monitoring", {
    query: { ...SQL_QUERY, text: "select trace_idd from traces" },
  });
  assert.ok(!wrong.ok);
  assert.equal(wrong.reason, "unknown_column");
  assert.ok(wrong.fix);
});

test("query_monitoring refuses kind sql in panels", async () => {
  const panels = await m.call("query_monitoring", {
    queries: [{ query: EXAMPLES.metric }, { query: SQL_QUERY }],
  });
  assert.ok(!panels.ok);
  assert.equal(panels.error, "invalid_params");
  assert.match(panels.message, /kind sql cannot be a panel/);
});

test("describe_monitoring_schema lists kind sql", async () => {
  const kinds = async () =>
    (
      await m.data<{ catalog: { kinds: { kind: string; note?: string }[] } }>(
        "describe_monitoring_schema",
        { part: "catalog" },
      )
    ).catalog.kinds;
  const sql = (await kinds()).find(({ kind }) => kind === "sql");
  assert.ok(sql);
  assert.match(sql.note ?? "", /run_rql/);
  assert.match(sql.note ?? "", /describe_rql_schema/);
});
