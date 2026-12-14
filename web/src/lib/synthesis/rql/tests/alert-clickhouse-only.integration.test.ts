import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { type ConfigOverride, resolveConfig } from "@/config";
import { OSS_EDITION } from "@/lib/composition/ports";
import { setClickHouseReadinessForTest } from "@/lib/platform/clickhouse/readiness-state";
import { CLICKHOUSE_SKIP } from "@/lib/platform/clickhouse/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { metricSeams } from "@/lib/synthesis/metrics/query";
import { evaluateAlerts } from "@/lib/views/alerts/evaluate";
import * as store from "@/lib/views/alerts/store";
import { sqlWidgetQuery } from "@/lib/views/dashboards/widget";
import { createPgRqlExecutor } from "../adapters/pg-executor";
import type { RqlEngine } from "../domain/engine";
import { sqlQueryRunner } from "../query";
import { createRqlGate } from "../run";
import {
  clickHouseTime,
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "./clickhouse-support";
import { pglitePoolOf } from "./test-support";

/**
 * Decision alerts-follow-store: an alert rule reads the store of the trace data. With
 * `telemetry.clickhouse.only` on, Postgres gets no new trace rows, so a rule fires from rows that
 * are only in ClickHouse. With the setting off, ClickHouse configured and `rqlClickhouse` on, an
 * alert still reads Postgres.
 */

const skip = CLICKHOUSE_SKIP;
const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";

let ch: RqlTestClickHouse;
let pglite: PGlite;
let db: ReturnType<typeof getDb>;
let now: Date;
let n = 0;
/** The engine of each RQL run of the rules, in order. */
const engines: RqlEngine[] = [];

before(async () => {
  if (skip) return;
  ch = await createRqlTestClickHouse();
  // Both journals are migrated above; the readiness check of the process reads them at its start.
  setClickHouseReadinessForTest(true);
  pglite = await createMigratedPGlite();
  db = drizzle(pglite, { schema }) as unknown as ReturnType<typeof getDb>;
  await pglite.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
  `);
});
beforeEach(async () => {
  if (skip) return;
  now = new Date(Math.floor(Date.now() / 1000) * 1000);
  engines.length = 0;
  await pglite.exec("delete from alert_rules; delete from otel_trace_summaries");
  await ch.telemetry.client.command({ query: "TRUNCATE TABLE traces" });
});
after(async () => {
  if (skip) return;
  await ch.drop();
  await pglite.close();
});

/** Kind sql through the RQL runner, on both stores, with the setting and the switch given. */
function useStores(only: boolean) {
  const config = resolveConfig({
    override: {
      flags: { rqlClickhouse: true },
      telemetry: {
        clickhouse: {
          ...ch.telemetry.settings,
          rqlUser: ch.user,
          rqlPassword: ch.password,
          only,
        },
      },
    } as ConfigOverride,
  });
  metricSeams.sql = sqlQueryRunner({
    run: {
      executors: {
        postgres: async () => createPgRqlExecutor(pglitePoolOf(pglite)),
        clickhouse: async () => ch.executor,
      },
      engine: {
        config,
        flags: { config, edition: OSS_EDITION, port: undefined, decisions: undefined },
      },
      gate: createRqlGate(),
      observe: async ({ engine }) => {
        engines.push(engine);
      },
      organizationOf: async () => ORG,
      random: () => 0.99,
    },
    alertGate: createRqlGate(1),
  });
}

async function failedTraceInClickHouse() {
  const at = clickHouseTime(now, 1 / 60);
  await ch.insert("traces", [
    { project_id: PROJECT, trace_id: `t${n++}`, started_at: at, updated_at: at, has_error: true },
  ]);
}

async function rule() {
  const id = await store.createAlertRule(
    PROJECT,
    {
      name: "Failed traces",
      query: sqlWidgetQuery("select count(*) as failed from traces where has_error"),
      operator: "above",
      threshold: 1,
      windowMinutes: 5,
      destinationIds: [],
    },
    "u",
    db,
  );
  assert.ok(id);
  return id;
}

test("with ClickHouse as the only store, an alert rule fires from rows that are only in ClickHouse", {
  skip,
}, async () => {
  useStores(true);
  const id = await rule();
  await failedTraceInClickHouse();
  await failedTraceInClickHouse();

  const result = await evaluateAlerts({ now: () => now }, db);
  assert.equal(result.failed, 0);
  const stored = await store.getAlertRule(PROJECT, id, db);
  assert.deepEqual([stored?.state, stored?.lastValue, stored?.lastError], ["alerting", 2, null]);
  assert.deepEqual(engines, ["clickhouse"]);
});

test("with the setting off and ClickHouse configured, an alert rule reads Postgres", {
  skip,
}, async () => {
  useStores(false);
  const id = await rule();
  // The rows are in ClickHouse only: the rule reads Postgres, finds none and does not fire.
  await failedTraceInClickHouse();
  await failedTraceInClickHouse();

  await evaluateAlerts({ now: () => now }, db);
  const stored = await store.getAlertRule(PROJECT, id, db);
  assert.deepEqual([stored?.state, stored?.lastValue], ["ok", 0]);
  assert.deepEqual(engines, ["postgres"]);
});
