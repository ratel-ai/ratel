import assert from "node:assert/strict";
import { test } from "node:test";
import { type ConfigOverride, resolveConfig } from "@/config";
import { OSS_EDITION } from "@/lib/composition/ports";
import { setClickHouseReadinessForTest } from "@/lib/platform/clickhouse/readiness-state";
import { compileRql } from "../compile";
import { RQL_TABLE_NAMES } from "../domain/catalog";
import { RQL_CLICKHOUSE_LATER, RQL_CLICKHOUSE_TABLES, rqlEngine, sameRows } from "../domain/engine";
import {
  chooseRqlEngine,
  clickHouseReadyForRql,
  compareShadow,
  type RqlShadowObservation,
  rqlClickHouseOn,
  rqlShadowOn,
} from "../engine";
import type { RqlExecutor } from "../ports/executor";
import { createRqlGate, type RqlRunDeps, runRql } from "../run";

// These tests read a migrated ClickHouse: the migration check is `readiness.integration.test.ts`.
setClickHouseReadinessForTest(true);

/**
 * The switches of RQL on ClickHouse in both states, the engine of each table and of an alert, and
 * the shadow mode: it compares the engines on a sample and never changes the answer.
 */

const SUBJECT = { organizationId: "org", projectId: "11111111-1111-4111-8111-111111111111" };
const READY = { url: "http://ch:8123", rqlPassword: "pw" };

function deps(override: ConfigOverride, clickhouse: Partial<typeof READY> = READY) {
  const config = resolveConfig({
    override: {
      ...override,
      telemetry: { clickhouse: { database: "ratel", requestTimeoutMs: 1000, ...clickhouse } },
    } as ConfigOverride,
  });
  return { config, flags: { config, edition: OSS_EDITION, port: undefined, decisions: undefined } };
}

test("the switches are off by default and on when forced", async () => {
  assert.equal(await rqlClickHouseOn(SUBJECT, deps({})), false);
  assert.equal(await rqlShadowOn(SUBJECT, deps({})), false);
  assert.equal(await rqlClickHouseOn(SUBJECT, deps({ flags: { rqlClickhouse: true } })), true);
  assert.equal(await rqlShadowOn(SUBJECT, deps({ flags: { rqlClickhouseShadow: true } })), true);
  // One switch does not turn on the other.
  assert.equal(await rqlShadowOn(SUBJECT, deps({ flags: { rqlClickhouse: true } })), false);
});

test("without a ClickHouse URL or the RQL password the switches are off, even with experimental features", async () => {
  for (const clickhouse of [{}, { url: READY.url }, { rqlPassword: "pw" }]) {
    for (const override of [
      { experimentalFeatures: true },
      { flags: { rqlClickhouse: true, rqlClickhouseShadow: true } },
    ] as ConfigOverride[]) {
      const off = deps(override, clickhouse);
      assert.equal(clickHouseReadyForRql(off.config), false);
      assert.equal(await rqlClickHouseOn(SUBJECT, off), false, JSON.stringify(clickhouse));
      assert.equal(await rqlShadowOn(SUBJECT, off), false, JSON.stringify(clickhouse));
    }
  }
  assert.equal(await rqlClickHouseOn(SUBJECT, deps({ experimentalFeatures: true })), true);
});

test("each table has an engine: the first five on ClickHouse, prompts and tool_calls later", () => {
  assert.deepEqual(
    [...RQL_CLICKHOUSE_TABLES, ...RQL_CLICKHOUSE_LATER].sort(),
    [...RQL_TABLE_NAMES].sort(),
  );
  for (const table of RQL_TABLE_NAMES) {
    const on = rqlEngine({ table, alert: false, checked: true, clickhouse: true });
    assert.equal(on, RQL_CLICKHOUSE_TABLES.includes(table) ? "clickhouse" : "postgres", table);
    assert.equal(rqlEngine({ table, alert: false, checked: true, clickhouse: false }), "postgres");
    assert.equal(rqlEngine({ table, alert: true, checked: true, clickhouse: true }), "postgres");
    assert.equal(rqlEngine({ table, alert: false, checked: false, clickhouse: true }), "postgres");
  }
});

test("an alert run stays on Postgres with the switch on", async () => {
  const on = deps({ flags: { rqlClickhouse: true } });
  const run = { table: "traces" as const, checked: true };
  assert.equal(await chooseRqlEngine({ ...run, alert: false }, SUBJECT, on), "clickhouse");
  assert.equal(await chooseRqlEngine({ ...run, alert: true }, SUBJECT, on), "postgres");
});

test("with ClickHouse as the only store, RQL answers from ClickHouse, an alert too, and the shadow mode is off", async () => {
  const only = deps({ flags: { rqlClickhouseShadow: true } }, { ...READY, only: true } as never);
  const run = { table: "traces" as const, checked: true };
  // The switch `rqlClickhouse` is off: the setting alone sends RQL to ClickHouse.
  assert.equal(await chooseRqlEngine({ ...run, alert: false }, SUBJECT, only), "clickhouse");
  assert.equal(await chooseRqlEngine({ ...run, alert: true }, SUBJECT, only), "clickhouse");
  // A table RQL does not have on ClickHouse yet, and an unchecked query, stay on Postgres.
  assert.equal(
    await chooseRqlEngine({ ...run, table: "tool_calls", alert: false }, SUBJECT, only),
    "postgres",
  );
  assert.equal(
    await chooseRqlEngine({ ...run, alert: false, checked: false }, SUBJECT, only),
    "postgres",
  );
  assert.equal(await rqlShadowOn(SUBJECT, only), false);
});

test("same rows: any order, numbers to 9 digits", () => {
  assert.ok(
    sameRows(
      [
        ["a", 1],
        ["b", 0.1 + 0.2],
      ],
      [
        ["b", 0.3],
        ["a", 1],
      ],
    ),
  );
  assert.ok(!sameRows([["a", 1]], [["a", 2]]));
  assert.ok(
    !sameRows(
      [["a", 1]],
      [
        ["a", 1],
        ["a", 1],
      ],
    ),
  );
});

test("a shadow outcome names counts and codes, never a value", () => {
  const run = {
    projectId: SUBJECT.projectId,
    table: "traces" as const,
    answered: "postgres" as const,
  };
  const ok = (rows: unknown[][]) => ({ ok: true as const, columns: [], rows, truncated: false });
  assert.equal(compareShadow(ok([["secret"]]), ok([["secret"]]), run).outcome, "same");
  const different = compareShadow(ok([["secret"]]), ok([["other"]]), run);
  assert.equal(different.outcome, "different");
  assert.ok(!JSON.stringify(different).includes("secret"));
  const failed = compareShadow(
    ok([]),
    { ok: false, error: { code: "rql_timeout", message: "m", fix: "f" } },
    run,
  );
  assert.deepEqual([failed.outcome, failed.error], ["failed", "rql_timeout"]);
});

/** An executor that answers rows of its own and counts its runs. */
function fake(rows: unknown[][]): RqlExecutor & { runs: number } {
  const executor = {
    runs: 0,
    async execute() {
      executor.runs += 1;
      return rows;
    },
  };
  return executor;
}

async function runWith(
  switches: ConfigOverride,
  random: number,
  alert = false,
  clickhouse: Partial<typeof READY> & { only?: boolean } = READY,
): Promise<{
  answer: unknown[][];
  pg: { runs: number };
  ch: { runs: number };
  shadows: RqlShadowObservation[];
}> {
  const compiled = await compileRql("select trace_id from traces", { now: new Date() });
  assert.ok(compiled.ok);
  const pg = fake([["from postgres"]]);
  const ch = fake([["from clickhouse"]]);
  const shadows: RqlShadowObservation[] = [];
  let done: () => void = () => {};
  const shadowed = new Promise<void>((resolve) => {
    done = resolve;
  });
  const runDeps: Partial<RqlRunDeps> = {
    executors: { postgres: async () => pg, clickhouse: async () => ch },
    engine: deps(switches, clickhouse as Partial<typeof READY>),
    random: () => random,
    shadow: (observation) => {
      shadows.push(observation);
      done();
    },
    gate: createRqlGate(),
    observe: async () => {},
    organizationOf: async () => SUBJECT.organizationId,
  };
  const result = await runRql(compiled, { projectId: SUBJECT.projectId, alert }, runDeps);
  assert.ok(result.ok, JSON.stringify(result));
  await Promise.race([shadowed, new Promise((resolve) => setTimeout(resolve, 200))]);
  return { answer: result.rows, pg, ch, shadows };
}

test("the switch chooses the executor of a run", async () => {
  const off = await runWith({}, 0.99);
  assert.deepEqual(off.answer, [["from postgres"]]);
  const on = await runWith({ flags: { rqlClickhouse: true } }, 0.99);
  assert.deepEqual(on.answer, [["from clickhouse"]]);
  assert.equal(on.pg.runs, 0);
  const alert = await runWith({ flags: { rqlClickhouse: true } }, 0.99, true);
  assert.deepEqual(alert.answer, [["from postgres"]]);
});

test("an alert run answers from ClickHouse with the setting on, and from Postgres with it off", async () => {
  // The setting on: the alert answers from ClickHouse, with the switch off, and Postgres never runs.
  const only = await runWith({}, 0.01, true, { ...READY, only: true });
  assert.deepEqual(only.answer, [["from clickhouse"]]);
  assert.deepEqual([only.pg.runs, only.ch.runs], [0, 1]);
  // The setting off and ClickHouse configured, the switch on too: Postgres answers.
  const both = await runWith({ flags: { rqlClickhouse: true } }, 0.01, true, READY);
  assert.deepEqual(both.answer, [["from postgres"]]);
  assert.deepEqual([both.pg.runs, both.ch.runs], [1, 0]);
});

test("the shadow mode runs the other engine on a sample and never changes the answer", async () => {
  const sampled = await runWith({ flags: { rqlClickhouseShadow: true } }, 0.01);
  assert.deepEqual(sampled.answer, [["from postgres"]], "the answer is Postgres's");
  assert.equal(sampled.ch.runs, 1, "ClickHouse ran as the shadow");
  assert.equal(sampled.shadows.length, 1);
  assert.equal(sampled.shadows[0].outcome, "different");
  assert.equal(sampled.shadows[0].answered, "postgres");

  const both = await runWith({ flags: { rqlClickhouse: true, rqlClickhouseShadow: true } }, 0.01);
  assert.deepEqual(both.answer, [["from clickhouse"]]);
  assert.equal(both.pg.runs, 1, "Postgres ran as the shadow");

  const unsampled = await runWith({ flags: { rqlClickhouseShadow: true } }, 0.5);
  assert.equal(unsampled.ch.runs, 0);
  assert.equal(unsampled.shadows.length, 0);

  const alert = await runWith({ flags: { rqlClickhouseShadow: true } }, 0.01, true);
  assert.equal(alert.ch.runs, 0, "an alert run has no shadow");
});
