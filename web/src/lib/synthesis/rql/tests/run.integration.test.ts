import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { seedSpans, seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import { compileRql, RQL_LIMITS } from "../compile";
import { createRqlGate, type RqlRunDeps, type RqlRunResult, runRql } from "../run";
import { createProcessRqlClickHouse, type RqlTestClickHouse } from "./clickhouse-support";

/**
 * The runner over the views of RQL on ClickHouse: the rows of a compiled query, its project only,
 * the default window, the views and their types, and the gate. The wall itself (the user of RQL,
 * its row policies, read-only, the timeout) is in `clickhouse-isolation.integration.test.ts`.
 */

const NOW = new Date();
const HOUR = 3_600_000;
const id = (prefix: string) => `${prefix}${randomUUID().replaceAll("-", "").slice(2)}`;
const a = { project: randomUUID(), trace: id("a1"), trace2: id("a2"), oldTrace: id("a3") };
const b = { project: randomUUID(), trace: id("b1") };

let ch: RqlTestClickHouse;

before(async () => {
  await seed();
  ch = await createProcessRqlClickHouse();
});
after(() => ch.drop());

test("a compiled query returns the rows of its project only", async () => {
  const result = await run(a.project, "select trace_id from traces order by trace_id");
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.rows, [[a.trace], [a.trace2]]);
  assert.ok(!JSON.stringify(result.rows).includes(b.trace));
});

test("one query over the parallel cap of a project is refused with a clear error", async () => {
  const gate = createRqlGate();
  const max = RQL_LIMITS.parallelQueriesPerProject;
  const compiled = await compileRql("select trace_id from traces", {
    now: NOW,
    content: "allowed",
  });
  assert.ok(compiled.ok);
  const results = await Promise.all(
    Array.from({ length: max + 1 }, () =>
      runRql(compiled, { projectId: a.project }, { ...quiet(), gate }),
    ),
  );
  const refused = results.filter((result) => !result.ok);
  assert.equal(results.filter((result) => result.ok).length, max);
  assert.equal(refused.length, 1);
  assert.ok(!refused[0].ok);
  assert.equal(refused[0].error.code, "rql_busy");
  assert.match(refused[0].error.message, new RegExp(`${max} queries at the same time`));
  assert.match(refused[0].error.fix, /run the query again/);
});

test("a query with no time filter reads the default window only", async () => {
  const result = await run(a.project, "select trace_id from traces");
  assert.ok(result.ok);
  assert.ok(!JSON.stringify(result.rows).includes(a.oldTrace), "the 48-hour-old trace is out");
});

test("a row of the views reads with a compiled query", async () => {
  const cases: [string, unknown[][]][] = [
    [
      "select trace_id, type, status, cost_usd from events where span_id = 'aaaa000000000001'",
      [[a.trace, "llm_call", "error", 0.5]],
    ],
    [
      `select trace_id, has_error, input_tokens, models from traces where trace_id = '${a.trace}'`,
      [[a.trace, true, 10, ["claude-sonnet-5"]]],
    ],
    ["select session_id, user_id, trace_count from sessions", [["sess-1", "user-1", 2]]],
    ["select user_id, session_count, trace_count from users", [["user-1", 1, 2]]],
  ];
  for (const [query, rows] of cases) {
    const result = await run(a.project, query);
    assert.ok(result.ok, `${query}: ${JSON.stringify(result)}`);
    assert.deepEqual(result.rows, rows, query);
    assert.equal(result.truncated, false);
  }
});

test("a boolean column gives true, false or null, computed or stored", async () => {
  const one = `from traces where trace_id = '${a.trace}'`;
  const inner =
    "(select trace_id, started_at, cost_usd > 0.1 as yes, cost_usd > 9 as no from traces) as t";
  const cases: [string, unknown[][]][] = [
    [
      `select has_error, not has_error, cost_usd > 0, cost_usd > 9 ${one}`,
      [[true, false, true, false]],
    ],
    [
      `select cost_usd between 0 and 1, cost_usd between 1 and 2, session_id in ('sess-1'), session_id in ('x', 'y') ${one}`,
      [[true, false, true, false]],
    ],
    [
      `select session_id like 'sess%', session_id like 'x%', session_id is null, session_id is not null, contains(models, 'x') ${one}`,
      [[true, false, false, true, false]],
    ],
    [
      `select cost_usd > 0 and has_error, cost_usd > 9 or not has_error, not (cost_usd > 9), (cost_usd > 9) is true, (cost_usd > 9) is not true ${one}`,
      [[true, false, true, false, true]],
    ],
    // No environment: the comparison is unknown, and stays null.
    [
      `select environment = 'x', not (environment = 'x'), environment in ('x'), environment like 'x%', coalesce(environment = 'x', cost_usd > 9), coalesce(environment = 'x', true) ${one}`,
      [[null, null, null, null, false, true]],
    ],
    [
      "select sum(cost_usd) between 1 and 2, sum(cost_usd) between 5 and 6, count(*) > 1, count(*) = 0 from traces",
      [[true, false, true, false]],
    ],
    [
      "select first(cost_usd > 0.1), last(cost_usd > 9), arg_max(cost_usd > 0.1, started_at), arg_min(cost_usd > 9, started_at), last(environment = 'x') from traces",
      [[true, false, true, false, null]],
    ],
    [
      `select yes, no, arg_max(yes, started_at), arg_min(no, started_at), yes = no from ${inner} group by yes, no`,
      [[true, false, true, false, false]],
    ],
    [
      `select lag(no) over (order by started_at), lead(yes) over (order by started_at) from ${inner} order by started_at`,
      [
        [null, true],
        [false, null],
      ],
    ],
    // A number stays a number: the count of a false condition is 0.
    [
      "select count_if(cost_usd > 9), count_if(cost_usd > 0.1), rate(cost_usd > 9), rate(cost_usd > 0.1), count(*) - 1 from traces",
      [[0, 2, 0, 1, 1]],
    ],
  ];
  for (const [query, rows] of cases) {
    const result = await run(a.project, query);
    assert.ok(result.ok, `${query}: ${JSON.stringify(result)}`);
    assert.deepEqual(result.rows, rows, query);
  }
});

test("events give exactly the five types, one per kind of span", async () => {
  const result = await run(
    a.project,
    "select type, count(*) from events group by type order by type",
  );
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(result.rows, [
    ["agent_run", 1],
    ["llm_call", 1],
    ["other", 1],
    ["search", 1],
    ["tool_call", 1],
  ]);
});

test("the result has typed columns, and no truncated mark when only its own LIMIT cuts it", async () => {
  const cut = await run(
    a.project,
    "select trace_id, started_at from traces order by trace_id limit 1",
  );
  assert.ok(cut.ok);
  assert.deepEqual(cut.columns, [
    { name: "trace_id", type: "text" },
    { name: "started_at", type: "timestamp" },
  ]);
  assert.equal(cut.rows.length, 1);
  assert.equal(cut.rows[0][0], a.trace);
  assert.match(String(cut.rows[0][1]), /^\d{4}-\d{2}-\d{2}T.*Z$/);
  assert.equal(cut.truncated, false);
  const whole = await run(a.project, "select trace_id from traces limit 2");
  assert.ok(whole.ok);
  assert.equal(whole.truncated, false);
});

function quiet(): Partial<RqlRunDeps> {
  return { executor: ch.executor, gate: createRqlGate(), observe: async () => {} };
}

async function run(project: string, query: string): Promise<RqlRunResult> {
  const compiled = await compileRql(query, { now: NOW, content: "allowed" });
  assert.ok(compiled.ok, `${query}: ${JSON.stringify(compiled)}`);
  return runRql(compiled, { projectId: project }, quiet());
}

async function seed(): Promise<void> {
  const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * HOUR);
  const span = (
    projectId: string,
    traceId: string,
    spanId: string,
    spanClass: string,
    statusCode: number,
    operationName: string | null = null,
  ) => ({
    id: randomUUID(),
    projectId,
    traceId,
    spanId,
    name: "chat",
    kind: 3,
    spanClass,
    startedAt: at(1),
    endedAt: at(1),
    durationMs: 12,
    statusCode,
    operationName,
    model: "claude-sonnet-5",
    costUsd: "0.5",
    sessionId: "sess-1",
    endUserId: "user-1",
    attributes: {},
  });
  await seedSpans([
    span(a.project, a.trace, "aaaa000000000001", "llm_call", 2, "chat"),
    span(a.project, a.trace, "aaaa000000000002", "tool", 1, "execute_tool"),
    span(a.project, a.trace, "aaaa000000000003", "ratel_search", 1),
    span(a.project, a.trace, "aaaa000000000004", "other", 1, "invoke_agent"),
    span(a.project, a.trace, "aaaa000000000005", "other", 1),
    span(b.project, b.trace, "bbbb000000000001", "llm_call", 1),
  ] as Parameters<typeof seedSpans>[0]);
  const summary = (projectId: string, traceId: string, hoursAgo: number) => ({
    projectId,
    traceId,
    startedAt: at(hoursAgo),
    durationMs: 100,
    hasError: true,
    inputTokens: 10,
    outputTokens: 5,
    costUsd: "0.5",
    models: ["claude-sonnet-5"],
    sessionId: "sess-1",
    endUserId: "user-1",
    spansMaxReceivedAt: NOW,
  });
  await seedTraceSummaries([
    summary(a.project, a.trace, 1),
    summary(a.project, a.trace2, 2),
    summary(a.project, a.oldTrace, 48),
    summary(b.project, b.trace, 1),
  ]);
}
