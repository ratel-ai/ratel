import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { openClickHouse } from "@/lib/platform/clickhouse/client";
import { createClickHouseRqlExecutor } from "../adapters/clickhouse-executor";
import { compileRql, RQL_LIMITS } from "../compile";
import type { RqlExecutor } from "../ports/executor";
import { createRqlGate, type RqlRunResult, runRql } from "../run";
import { clickHouseTime, createRqlTestClickHouse } from "./clickhouse-support";

/**
 * The conformance suite of the `RqlExecutor` port on ClickHouse (the server of
 * `TEST_CLICKHOUSE_URL`), through the runner: rows, the limit, the cell and byte caps, the
 * isolation of a project, the timeout and the login.
 */

interface SeedTrace {
  trace: string;
  hoursAgo: number;
  session?: string | null;
  inputTokens?: number;
  costUsd?: number;
}

interface Engine {
  executor: RqlExecutor;
  /** Writes traces of one project. */
  seed(project: string, traces: SeedTrace[]): Promise<void>;
  /** An executor whose login fails. */
  broken(): Promise<RqlExecutor & { close?(): Promise<void> }>;
  close(): Promise<void>;
}

const NOW = new Date();
const HOUR = 3_600_000;

describe("RqlExecutor on ClickHouse", () => {
  let engine: Engine;
  const a = randomUUID();
  const b = randomUUID();
  const long = "x".repeat(RQL_LIMITS.maxCellChars + 500);

  before(async () => {
    engine = await openClickHouseEngine();
    await engine.seed(a, [
      { trace: "a1", hoursAgo: 1, session: "s1", inputTokens: 10, costUsd: 0.25 },
      { trace: "a2", hoursAgo: 2, session: "s1", inputTokens: 20, costUsd: 0.5 },
      { trace: "a3", hoursAgo: 3, session: null, inputTokens: 30, costUsd: 1 },
      // Outside the default window.
      { trace: "a4", hoursAgo: 48, session: "s1", inputTokens: 1000, costUsd: 9 },
    ]);
    await engine.seed(b, [{ trace: "b1", hoursAgo: 1, session: "s1", inputTokens: 5 }]);
  });
  after(() => engine.close());

  async function run(
    project: string,
    text: string,
    options: { timeoutMs?: number; executor?: RqlExecutor } = {},
  ): Promise<RqlRunResult> {
    const compiled = await compileRql(text, { now: NOW, content: "allowed" });
    assert.ok(compiled.ok, JSON.stringify(compiled));
    return runRql(
      compiled,
      { projectId: project },
      {
        executor: options.executor ?? engine.executor,
        gate: createRqlGate(),
        observe: async () => {},
        organizationOf: async () => "org",
        ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
      },
    );
  }

  test("rows: the rows of the query, typed", async () => {
    const result = await run(
      a,
      "select trace_id, input_tokens, cost_usd, started_at from traces order by trace_id",
    );
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual(
      result.rows.map((row) => row.slice(0, 3)),
      [
        ["a1", 10, 0.25],
        ["a2", 20, 0.5],
        ["a3", 30, 1],
      ],
    );
    assert.equal(result.rows[0][3], new Date(NOW.getTime() - HOUR).toISOString());
    assert.equal(result.truncated, false);
  });

  test("rows: aggregates and the totals tables", async () => {
    const totals = await run(a, "select count(*), sum(input_tokens), avg(cost_usd) from traces");
    assert.ok(totals.ok, JSON.stringify(totals));
    assert.deepEqual(totals.rows, [[3, 60, 1.75 / 3]]);
    const sessions = await run(a, "select session_id, trace_count, input_tokens from sessions");
    assert.ok(sessions.ok, JSON.stringify(sessions));
    assert.deepEqual(sessions.rows, [["s1", 2, 30]]);
  });

  test("rows: the query's own LIMIT is no cut; a cap of Ratel is", async () => {
    const own = await run(a, "select trace_id from traces order by trace_id limit 2");
    assert.ok(own.ok);
    assert.deepEqual(own.rows, [["a1"], ["a2"]]);
    assert.equal(own.truncated, false);
  });

  test("isolation: a project reads its rows only, an unknown project none", async () => {
    const ofB = await run(b, "select trace_id from traces");
    assert.ok(ofB.ok);
    assert.deepEqual(ofB.rows, [["b1"]]);
    const none = await run(randomUUID(), "select count(*) from traces");
    assert.ok(none.ok);
    assert.deepEqual(none.rows, [[0]]);
  });

  test("caps: a long cell is cut and marks the result truncated", async () => {
    const project = randomUUID();
    await engine.seed(project, [{ trace: "long", hoursAgo: 1, session: long }]);
    const result = await run(project, "select session_id from traces");
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal((result.rows[0][0] as string).length, RQL_LIMITS.maxCellChars);
    assert.equal(result.truncated, true);
  });

  test("caps: the rows stop at the byte cap", async () => {
    const project = randomUUID();
    const count = Math.ceil((2 * RQL_LIMITS.maxResultBytes) / RQL_LIMITS.maxCellChars);
    await engine.seed(
      project,
      Array.from({ length: count }, (_, i) => ({
        trace: `t${String(i).padStart(5, "0")}`,
        hoursAgo: 1,
        session: `${i}`.padEnd(RQL_LIMITS.maxCellChars, "y"),
      })),
    );
    const result = await run(project, `select session_id from traces limit ${RQL_LIMITS.maxLimit}`);
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(result.truncated, true);
    assert.ok(result.rows.length < count, `${result.rows.length} rows`);
    assert.ok(Buffer.byteLength(JSON.stringify(result.rows)) <= RQL_LIMITS.maxResultBytes);
  });

  test("timeout: a query past its timeout is rql_timeout", async () => {
    const result = await run(
      a,
      "select count(*) from events where name like '%x%' or name like '%y%'",
      { timeoutMs: 1 },
    );
    assert.equal(!result.ok && result.error.code, "rql_timeout", JSON.stringify(result));
  });

  test("login: an executor that cannot log in is rql_unavailable", async () => {
    const broken = await engine.broken();
    try {
      const result = await run(a, "select count(*) from traces", { executor: broken });
      assert.equal(!result.ok && result.error.code, "rql_unavailable", JSON.stringify(result));
    } finally {
      await broken.close?.();
    }
  });
});

async function openClickHouseEngine(): Promise<Engine> {
  const ch = await createRqlTestClickHouse();
  return {
    executor: ch.executor,
    async seed(project, traces) {
      await ch.insert(
        "traces",
        traces.map((trace) => ({
          project_id: project,
          trace_id: trace.trace,
          started_at: clickHouseTime(NOW, trace.hoursAgo),
          updated_at: clickHouseTime(NOW, trace.hoursAgo),
          duration_ms: 100,
          input_tokens: trace.inputTokens ?? 0,
          cost_usd: trace.costUsd ?? 0,
          session_id: trace.session ?? null,
        })),
      );
    },
    async broken() {
      const client = await openClickHouse(
        { ...ch.telemetry.settings, user: ch.user, password: "wrong" },
        { database: ch.rqlDatabase },
      );
      return Object.assign(
        createClickHouseRqlExecutor({ client, password: "wrong", database: ch.rqlDatabase }),
        { close: () => client.close() },
      );
    },
    close: () => ch.drop(),
  };
}
