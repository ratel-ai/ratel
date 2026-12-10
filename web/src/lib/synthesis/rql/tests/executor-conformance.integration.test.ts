import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { openClickHouse } from "@/lib/platform/clickhouse/client";
import { CLICKHOUSE_SKIP } from "@/lib/platform/clickhouse/test-support";
import { createClickHouseRqlExecutor } from "../adapters/clickhouse-executor";
import { createPgRqlExecutor, type RqlPool } from "../adapters/pg-executor";
import { compileRql, RQL_LIMITS } from "../compile";
import type { RqlExecutor } from "../ports/executor";
import { createRqlGate, type RqlRunResult, runRql } from "../run";
import { clickHouseTime, createRqlTestClickHouse } from "./clickhouse-support";
import { pglitePool } from "./test-support";

/**
 * The conformance suite of the `RqlExecutor` port: the same queries on the same rows give the same
 * answer on each adapter, through the runner. Rows, the limit, the cell and byte caps, the
 * isolation of a project, the timeout and the login. The Postgres adapter runs on PGlite (which
 * does not enforce `statement_timeout`: its timeout case needs Postgres); the ClickHouse adapter
 * runs on the server of `TEST_CLICKHOUSE_URL`, and skips without it.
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
  /** Whether the engine stops a query at its timeout (PGlite does not). */
  enforcesTimeout: boolean;
  close(): Promise<void>;
}

const NOW = new Date();
const HOUR = 3_600_000;

const ENGINES: { name: string; skip: string | false; open(): Promise<Engine> }[] = [
  { name: "postgres (pglite)", skip: false, open: openPostgres },
  { name: "clickhouse", skip: CLICKHOUSE_SKIP, open: openClickHouseEngine },
];

for (const { name, skip, open } of ENGINES) {
  describe(`RqlExecutor on ${name}`, { skip }, () => {
    let engine: Engine;
    const a = randomUUID();
    const b = randomUUID();
    const long = "x".repeat(RQL_LIMITS.maxCellChars + 500);

    before(async () => {
      engine = await open();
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
      const compiled = await compileRql(text, { now: NOW });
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
      const result = await run(
        project,
        `select session_id from traces limit ${RQL_LIMITS.maxLimit}`,
      );
      assert.ok(result.ok, JSON.stringify(result));
      assert.equal(result.truncated, true);
      assert.ok(result.rows.length < count, `${result.rows.length} rows`);
      assert.ok(Buffer.byteLength(JSON.stringify(result.rows)) <= RQL_LIMITS.maxResultBytes);
    });

    test("timeout: a query past its timeout is rql_timeout", async (t) => {
      if (!engine.enforcesTimeout) return t.skip("PGlite does not enforce statement_timeout");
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
}

async function openPostgres(): Promise<Engine> {
  const pool = await pglitePool();
  const query = async (text: string, values: unknown[]) => {
    const client = await pool.connect();
    try {
      await client.query({ text, values });
    } finally {
      client.release();
    }
  };
  const projects = new Set<string>();
  return {
    executor: createPgRqlExecutor(pool),
    async seed(project, traces) {
      if (!projects.has(project)) {
        projects.add(project);
        await query(
          "insert into projects (id, organization_id, name, slug) values ($1, $2, $3, $3)",
          [project, randomUUID(), `p-${project.slice(0, 8)}`],
        );
      }
      for (const trace of traces) {
        await query(
          `insert into otel_trace_summaries (project_id, trace_id, started_at, duration_ms, has_error,
             input_tokens, output_tokens, cost_usd, models, session_id, spans_max_received_at)
           values ($1, $2, $3, 100, false, $4, 0, $5, '{}', $6, now())`,
          [
            project,
            trace.trace,
            new Date(NOW.getTime() - trace.hoursAgo * HOUR).toISOString(),
            trace.inputTokens ?? 0,
            trace.costUsd ?? 0,
            trace.session ?? null,
          ],
        );
      }
    },
    async broken() {
      const failing: RqlPool = {
        connect: () => Promise.reject(new Error("password authentication failed")),
      };
      return createPgRqlExecutor(failing);
    },
    enforcesTimeout: false,
    close: () => pool.end(),
  };
}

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
    enforcesTimeout: true,
    close: () => ch.drop(),
  };
}
