import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { ClickHouseClient } from "@clickhouse/client";
import { type ConfigOverride, resolveConfig } from "@/config";
import { OSS_EDITION } from "@/lib/composition/ports";
import { McpOperationError } from "@/lib/mcp/errors";
import { setClickHouseReadinessForTest } from "@/lib/platform/clickhouse/readiness-state";
import { CLICKHOUSE_SKIP } from "@/lib/platform/clickhouse/test-support";
import { createClickHouseRqlExecutor } from "../adapters/clickhouse-executor";
import { RQL_PROJECT_KEY_SETTING, RQL_PROJECT_SETTING, rqlSecrets } from "../clickhouse/access";
import { compileRql } from "../compile";
import type { RqlShadowObservation } from "../engine";
import type { RqlExecutor } from "../ports/executor";
import { createRqlGate, type RqlRunDeps, type RqlRunResult, runRql } from "../run";
import { createRqlTestClickHouse, type RqlTestClickHouse } from "./clickhouse-support";

/**
 * No part of a secret of RQL (the password, the secret of the project keys, the key of the
 * project) leaves through a ClickHouse error: not in the error the executor throws (its message,
 * its stack, its cause), not in the shadow log, not in the answer of `run_rql`. Each case makes the
 * real server fail on a query of a project. The secrets are never written here: they come from
 * the throwaway user of the test. Skips without `TEST_CLICKHOUSE_URL`.
 */

setClickHouseReadinessForTest(true);

const PROJECT = "11111111-1111-4111-8111-111111111111";
const SUBJECT = { organizationId: "org", projectId: PROJECT };
const skip = { skip: CLICKHOUSE_SKIP };
let ch: RqlTestClickHouse;

before(async () => {
  if (CLICKHOUSE_SKIP) return;
  ch = await createRqlTestClickHouse();
});

after(async () => {
  await ch?.drop();
});

type QueryParams = Parameters<ClickHouseClient["query"]>[0];

/** The ways a query of the project fails on the server, each made by changing what is sent. */
const FAILURES: Record<string, (params: QueryParams, database: string) => QueryParams> = {
  // The case found in staging: ClickHouse prints the row policy, with the secret of the keys.
  "no project setting": (params) => ({ ...params, clickhouse_settings: {} }),
  "a syntax error": (params) => ({ ...params, query: `${params.query} WHERE (` }),
  "a missing column": (params, database) => ({
    ...params,
    query: `SELECT no_such_column FROM ${database}.traces`,
  }),
  "a refused setting": (params) => ({
    ...params,
    clickhouse_settings: { ...params.clickhouse_settings, max_threads: 1 },
  }),
};

/** A client of the user of RQL that changes each query as a failure says, then sends it. */
function failing(change: (params: QueryParams, database: string) => QueryParams) {
  const raw: unknown[] = [];
  const client = {
    query: async (params: QueryParams) => {
      try {
        return await ch.rql.query(change(params, ch.rqlDatabase) as never);
      } catch (error) {
        raw.push(error);
        throw error;
      }
    },
  } as unknown as Pick<ClickHouseClient, "query">;
  const executor = createClickHouseRqlExecutor({
    client,
    password: ch.password,
    database: ch.rqlDatabase,
  });
  return { executor, raw };
}

/** The fragments of a secret that are found in the text: six characters in a row is a leak. */
function leaks(text: string): string[] {
  const found: string[] = [];
  for (const [n, secret] of rqlSecrets(ch.password, PROJECT).entries()) {
    for (let i = 0; i + 6 <= secret.length; i++) {
      if (text.includes(secret.slice(i, i + 6))) {
        found.push(`secret ${n} at ${i}`);
        break;
      }
    }
  }
  return found;
}

/** Each text an error carries: own fields, message, stack, and the same of its causes. */
function textsOf(error: unknown, depth = 0): string[] {
  if (!(error instanceof Error) || depth > 4) return [String(error)];
  const own = error as Error & { cause?: unknown };
  return [
    error.message,
    error.stack ?? "",
    JSON.stringify(error),
    ...Object.keys(error).map((key) => String((error as unknown as Record<string, unknown>)[key])),
    ...(own.cause === undefined ? [] : textsOf(own.cause, depth + 1)),
  ];
}

function engineDeps(override: ConfigOverride) {
  const config = resolveConfig({
    override: {
      ...override,
      telemetry: {
        clickhouse: {
          database: "ratel",
          requestTimeoutMs: 1000,
          url: "http://ch",
          rqlPassword: "x",
        },
      },
    } as ConfigOverride,
  });
  return { config, flags: { config, edition: OSS_EDITION, port: undefined, decisions: undefined } };
}

const postgres: RqlExecutor = { execute: async () => [["from postgres"]] };

/** One run of `runRql` with the shadow mode on; it waits for the shadow outcome. */
async function run(
  clickhouse: RqlExecutor,
  answerFromClickHouse: boolean,
): Promise<{ result: RqlRunResult; shadows: RqlShadowObservation[] }> {
  const compiled = await compileRql("select trace_id from traces", { now: new Date() });
  assert.ok(compiled.ok);
  const shadows: RqlShadowObservation[] = [];
  let done: () => void = () => {};
  const shadowed = new Promise<void>((resolve) => {
    done = resolve;
  });
  const deps: Partial<RqlRunDeps> = {
    executors: { postgres: async () => postgres, clickhouse: async () => clickhouse },
    engine: engineDeps({
      flags: { rqlClickhouse: answerFromClickHouse, rqlClickhouseShadow: true },
    }),
    random: () => 0,
    shadow: (observation) => {
      shadows.push(observation);
      done();
    },
    gate: createRqlGate(),
    observe: async () => {},
    organizationOf: async () => SUBJECT.organizationId,
  };
  const result = await runRql(compiled, { projectId: PROJECT }, deps);
  await Promise.race([shadowed, new Promise((resolve) => setTimeout(resolve, 2000))]);
  return { result, shadows };
}

/** The error of `run_rql` for a failed run: what the MCP answer carries (`queryRefusal`). */
function runRqlAnswer(result: RqlRunResult): string {
  assert.ok(!result.ok);
  const { code, message, fix } = result.error;
  const refusal = new McpOperationError("invalid_params", message, { reason: code, fix });
  return JSON.stringify({ message: refusal.message, ...refusal.detail });
}

test(
  "the case of staging leaks the secret of the keys when ClickHouse is asked as is",
  skip,
  async () => {
    // The proof the check below bites: the raw server error holds the secret.
    const { executor, raw } = failing(FAILURES["no project setting"]);
    await assert.rejects(
      executor.execute({
        projectId: PROJECT,
        sql: "",
        params: [],
        checked: await checked(),
        timeoutMs: 10_000,
        maxBytes: 1_000_000,
        maxRowBytes: 10_000,
        maxHeldBytes: 10_000_000,
      }),
    );
    assert.equal(raw.length, 1);
    assert.notDeepEqual(leaks(textsOf(raw[0]).join("\n")), [], "the raw error holds a secret");
  },
);

for (const [name, change] of Object.entries(FAILURES)) {
  test(`${name}: the executor's error holds no part of a secret`, skip, async () => {
    const { executor, raw } = failing(change);
    const error = await executor
      .execute({
        projectId: PROJECT,
        sql: "",
        params: [],
        checked: await checked(),
        timeoutMs: 10_000,
        maxBytes: 1_000_000,
        maxRowBytes: 10_000,
        maxHeldBytes: 10_000_000,
      })
      .then(
        () => assert.fail("the query should fail"),
        (thrown: unknown) => thrown,
      );
    assert.equal(raw.length, 1, "ClickHouse refused the query");
    assert.deepEqual(leaks(textsOf(error).join("\n")), []);
    // The cleaned error still says what went wrong.
    assert.match((error as Error).message, /\S/);
  });

  test(
    `${name}: the answer of run_rql and the shadow log hold no part of a secret`,
    skip,
    async () => {
      // ClickHouse answers: its error is the answer, and Postgres runs as the shadow.
      const answered = await run(failing(change).executor, true);
      assert.ok(!answered.result.ok, "the run fails on ClickHouse");
      assert.deepEqual(leaks(runRqlAnswer(answered.result)), []);
      assert.deepEqual(leaks(JSON.stringify(answered.result)), []);
      assert.equal(answered.shadows.length, 1);
      assert.deepEqual(leaks(JSON.stringify(answered.shadows)), []);

      // Postgres answers, and ClickHouse fails as the shadow: the shadow log names a code only.
      const shadowed = await run(failing(change).executor, false);
      assert.ok(shadowed.result.ok);
      assert.equal(shadowed.shadows.length, 1);
      assert.equal(shadowed.shadows[0]?.outcome, "failed");
      assert.deepEqual(leaks(JSON.stringify(shadowed.shadows)), []);
    },
  );
}

async function checked() {
  const compiled = await compileRql("select trace_id from traces", { now: new Date() });
  assert.ok(compiled.ok && compiled.query);
  return { query: compiled.query, columns: compiled.columns, limit: compiled.limit + 1 };
}

// The names of the settings stay as the executor sends them: a rename would change the cases above.
test("the executor sends the project and its key as the two settings", () => {
  assert.equal(RQL_PROJECT_SETTING, "SQL_rql_project_id");
  assert.equal(RQL_PROJECT_KEY_SETTING, "SQL_rql_project_key");
});
