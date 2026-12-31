import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { resetConfigForTests } from "@/config";
import { FEATURE_TRACER } from "@/lib/contracts/feature-spans";
import { compileRql, RQL_LIMITS, type RqlCompiled } from "../compile";
import type { RqlExecution, RqlExecutor } from "../ports/executor";
import { RqlQueryError, RqlSetupError } from "../ports/executor";
import { createRqlGate, type RqlRunDeps, type RqlRunObservation, runRql } from "../run";

const NOW = new Date("2026-11-25T12:00:00.000Z");
const PROJECT = "11111111-1111-4111-8111-111111111111";

async function compiled(text: string): Promise<RqlCompiled> {
  const result = await compileRql(text, { now: NOW, content: "allowed" });
  assert.ok(result.ok, JSON.stringify(result));
  return result;
}

function fakeExecutor(answer: (run: RqlExecution) => Promise<unknown[][]>): {
  executor: RqlExecutor;
  runs: RqlExecution[];
} {
  const runs: RqlExecution[] = [];
  return {
    runs,
    executor: {
      execute: (run) => {
        runs.push(run);
        return answer(run);
      },
    },
  };
}

function deps(executor: RqlExecutor, extra: Partial<RqlRunDeps> = {}) {
  const observed: RqlRunObservation[] = [];
  return {
    observed,
    deps: {
      executor,
      gate: createRqlGate(),
      observe: async (observation: RqlRunObservation) => {
        observed.push(observation);
      },
      ...extra,
    } satisfies Partial<RqlRunDeps>,
  };
}

test("the runner asks for one row more than the limit, with the project and the timeout", async () => {
  const query = await compiled("select trace_id from traces limit 5");
  const { executor, runs } = fakeExecutor(async () => [["a"]]);
  await runRql(query, { projectId: PROJECT }, deps(executor).deps);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].projectId, PROJECT);
  // The checked query of the compiler, its columns, and the limit plus one.
  assert.equal(runs[0].query, query.query);
  assert.deepEqual(runs[0].columns, query.columns);
  assert.equal(runs[0].limit, 6);
  assert.equal(runs[0].maxBytes, RQL_LIMITS.maxResultBytes);
  assert.equal(runs[0].timeoutMs, RQL_LIMITS.timeoutMs);
});

test("the result has the typed columns, the rows and no truncated mark under the cap", async () => {
  const query = await compiled(
    "select trace_id, count(*), sum(cost_usd) from traces group by trace_id",
  );
  const { executor } = fakeExecutor(async () => [["t1", "3", "0.250000"]]);
  const result = await runRql(query, { projectId: PROJECT }, deps(executor).deps);
  assert.deepEqual(result, {
    ok: true,
    columns: [
      { name: "trace_id", type: "text" },
      { name: "count", type: "integer" },
      { name: "sum", type: "number" },
    ],
    rows: [["t1", 3, 0.25]],
    truncated: false,
  });
});

test("a result cut by the row cap of Ratel is marked truncated and keeps limit rows", async () => {
  // No LIMIT: the default cap cuts.
  const none = await compiled("select trace_id from traces");
  const many = Array.from({ length: RQL_LIMITS.defaultLimit + 1 }, (_, i) => [`t${i}`]);
  const { executor } = fakeExecutor(async () => many);
  const cut = await runRql(none, { projectId: PROJECT }, deps(executor).deps);
  assert.ok(cut.ok);
  assert.equal(cut.rows.length, RQL_LIMITS.defaultLimit);
  assert.equal(cut.truncated, true);
  // A LIMIT over the most rows is lowered to it: the cap cuts.
  const over = await compiled(`select trace_id from traces limit ${RQL_LIMITS.maxLimit + 5}`);
  const { executor: overExecutor } = fakeExecutor(async () =>
    Array.from({ length: RQL_LIMITS.maxLimit + 1 }, (_, i) => [`t${i}`]),
  );
  const lowered = await runRql(over, { projectId: PROJECT }, deps(overExecutor).deps);
  assert.ok(lowered.ok);
  assert.equal(lowered.rows.length, RQL_LIMITS.maxLimit);
  assert.equal(lowered.truncated, true);
  // A LIMIT of the most rows is the cap itself (the metric form writes it): a cut there is marked.
  const atCap = await compiled(`select trace_id from traces limit ${RQL_LIMITS.maxLimit}`);
  const full = await runRql(atCap, { projectId: PROJECT }, deps(overExecutor).deps);
  assert.ok(full.ok);
  assert.equal(full.truncated, true);
});

test("a query's own LIMIT that is reached is no cut: the result is whole", async () => {
  const query = await compiled("select trace_id from traces limit 2");
  const { executor } = fakeExecutor(async () => [["a"], ["b"], ["c"]]);
  const result = await runRql(query, { projectId: PROJECT }, deps(executor).deps);
  assert.ok(result.ok);
  assert.deepEqual(result.rows, [["a"], ["b"]]);
  assert.equal(result.truncated, false);
});

test("a timestamp is an ISO string", async () => {
  const query = await compiled("select started_at from traces");
  const { executor } = fakeExecutor(async () => [[new Date("2026-11-25T10:00:00.000Z")]]);
  const result = await runRql(query, { projectId: PROJECT }, deps(executor).deps);
  assert.ok(result.ok);
  assert.deepEqual(result.rows, [["2026-11-25T10:00:00.000Z"]]);
});

test("one query over the parallel cap of a project is refused, another project still runs", async () => {
  const query = await compiled("select trace_id from traces");
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { executor, runs } = fakeExecutor(async () => {
    await held;
    return [];
  });
  const { deps: shared } = deps(executor);
  const running = Array.from({ length: RQL_LIMITS.parallelQueriesPerProject }, () =>
    runRql(query, { projectId: PROJECT }, shared),
  );
  const fifth = await runRql(query, { projectId: PROJECT }, shared);
  assert.equal(fifth.ok, false);
  assert.ok(!fifth.ok);
  assert.equal(fifth.error.code, "rql_busy");
  assert.match(fifth.error.message, new RegExp(`${RQL_LIMITS.parallelQueriesPerProject} queries`));
  assert.ok(fifth.error.fix.length > 0);
  assert.equal(runs.length, RQL_LIMITS.parallelQueriesPerProject, "the fifth never ran");

  const other = runRql(query, { projectId: "22222222-2222-4222-8222-222222222222" }, shared);
  release();
  await Promise.all([...running, other]);
  assert.equal(runs.length, RQL_LIMITS.parallelQueriesPerProject + 1);
  const after = await runRql(query, { projectId: PROJECT }, shared);
  assert.ok(after.ok, "a finished query frees its place");
});

test("a failed query frees its place in the gate", async () => {
  const query = await compiled("select trace_id from traces");
  const { executor } = fakeExecutor(async () => {
    throw new RqlQueryError("failed", "boom");
  });
  const { deps: shared } = deps(executor);
  for (let i = 0; i < RQL_LIMITS.parallelQueriesPerProject + 1; i++) {
    const result = await runRql(query, { projectId: PROJECT }, shared);
    assert.ok(!result.ok);
    assert.equal(result.error.code, "rql_query_failed");
  }
});

test("database errors map to RQL errors with a code, a message and a fix", async () => {
  const query = await compiled("select trace_id from traces");
  const cases: [unknown, string][] = [
    [new RqlQueryError("timeout", "the query ran too long"), "rql_timeout"],
    [new RqlQueryError("permission", "ACCESS_DENIED"), "rql_permission_denied"],
    [new RqlQueryError("read_only", "READONLY"), "rql_read_only"],
    [new RqlSetupError(new Error("AUTHENTICATION_FAILED")), "rql_unavailable"],
    [new RqlQueryError("failed", "division by zero"), "rql_query_failed"],
  ];
  for (const [error, code] of cases) {
    const { executor } = fakeExecutor(async () => {
      throw error;
    });
    const result = await runRql(query, { projectId: PROJECT }, deps(executor).deps);
    assert.ok(!result.ok);
    assert.equal(result.error.code, code);
    assert.ok(result.error.message.length > 0 && result.error.fix.length > 0, code);
  }
  const timeout = await runRql(
    query,
    { projectId: PROJECT },
    deps(
      fakeExecutor(async () => {
        throw new RqlQueryError("timeout", "the query ran too long");
      }).executor,
    ).deps,
  );
  assert.ok(
    !timeout.ok && timeout.error.message.includes(`${RQL_LIMITS.timeoutMs / 1000} seconds`),
  );
});

test("an error that is not a database error is thrown again", async () => {
  const query = await compiled("select trace_id from traces");
  const { executor } = fakeExecutor(async () => {
    throw new TypeError("a bug");
  });
  await assert.rejects(runRql(query, { projectId: PROJECT }, deps(executor).deps), TypeError);
});

test("each run is observed with numbers and an outcome code, never the query or a literal", async () => {
  const query = await compiled("select trace_id from traces where service_name = 'secret-svc'");
  const { executor } = fakeExecutor(async () =>
    Array.from({ length: RQL_LIMITS.defaultLimit + 1 }, () => ["a"]),
  );
  const { deps: run, observed } = deps(executor);
  await runRql(query, { projectId: PROJECT }, run);
  assert.equal(observed.length, 1);
  const [observation] = observed;
  assert.deepEqual(Object.keys(observation).sort(), [
    "columnCount",
    "durationMs",
    "outcome",
    "projectId",
    "rowCount",
    "table",
    "truncated",
  ]);
  assert.equal(observation.table, "traces");
  assert.equal(observation.columnCount, 1);
  assert.equal(observation.rowCount, RQL_LIMITS.defaultLimit);
  assert.equal(observation.outcome, "ok");
  assert.equal(observation.truncated, true);
  assert.ok(!JSON.stringify(observation).includes("secret-svc"));

  const { deps: busy, observed: busyObserved } = deps(executor, {
    gate: { enter: () => undefined, wait: async () => undefined },
  });
  await runRql(query, { projectId: PROJECT }, busy);
  assert.equal(busyObserved[0].outcome, "rql_busy");
});

test("each run is one feature.rql.run span with the same numbers and no query text", async () => {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  const query = await compiled("select trace_id from traces where service_name = 'secret-svc'");
  const { executor } = fakeExecutor(async () => [["a"]]);
  await runRql(
    query,
    { projectId: PROJECT },
    deps(executor, { tracer: provider.getTracer(FEATURE_TRACER) }).deps,
  );
  const [span] = exporter.getFinishedSpans();
  assert.equal(span?.name, "feature.rql.run");
  assert.equal(span?.attributes["rql.table"], "traces");
  assert.equal(span?.attributes["rql.column_count"], 1);
  assert.equal(span?.attributes["rql.row_count"], 1);
  assert.equal(span?.attributes["rql.outcome"], "ok");
  assert.equal(typeof span?.attributes["rql.duration_ms"], "number");
  assert.ok(!JSON.stringify(span?.attributes).includes("secret-svc"));
  assert.ok(!JSON.stringify(span?.attributes).includes("select"));
});

test("a run without CLICKHOUSE_RQL_PASSWORD fails with an error that names the setting", async (t) => {
  const saved = process.env.CLICKHOUSE_RQL_PASSWORD;
  delete process.env.CLICKHOUSE_RQL_PASSWORD;
  resetConfigForTests();
  t.after(() => {
    if (saved === undefined) delete process.env.CLICKHOUSE_RQL_PASSWORD;
    else process.env.CLICKHOUSE_RQL_PASSWORD = saved;
    resetConfigForTests();
  });
  const query = await compiled("select trace_id from traces");
  // No executor: the process's ClickHouse executor, which needs the password.
  const result = await runRql(
    query,
    { projectId: PROJECT },
    { gate: createRqlGate(), organizationOf: async () => "org", observe: async () => {} },
  );
  assert.ok(!result.ok);
  assert.equal(result.error.code, "rql_unavailable");
  assert.match(result.error.message, /CLICKHOUSE_RQL_PASSWORD/);
  assert.match(result.error.fix, /CLICKHOUSE_RQL_PASSWORD/);
});
