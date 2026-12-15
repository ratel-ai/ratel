import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { metricSeams } from "@/lib/synthesis/metrics/query";
import { evaluateAlerts } from "@/lib/views/alerts/evaluate";
import * as store from "@/lib/views/alerts/store";
import { sqlWidgetQuery } from "@/lib/views/dashboards/widget";
import { sqlQueryRunner } from "../query";
import { createRqlGate } from "../run";
import {
  clickHouseTime,
  createRqlTestClickHouse,
  type RqlTestClickHouse,
} from "./clickhouse-support";

/**
 * An alert rule reads the trace data in ClickHouse, as every RQL query does: a rule fires from
 * rows that are only there.
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";

let ch: RqlTestClickHouse;
let pglite: PGlite;
let db: ReturnType<typeof getDb>;
let now: Date;
let n = 0;
/** The RQL runs of the rules. */
let runs = 0;

before(async () => {
  ch = await createRqlTestClickHouse();
  pglite = await createMigratedPGlite();
  db = drizzle(pglite, { schema }) as unknown as ReturnType<typeof getDb>;
  await pglite.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
  `);
  metricSeams.sql = sqlQueryRunner({
    run: {
      executor: ch.executor,
      gate: createRqlGate(),
      observe: async () => {
        runs++;
      },
      organizationOf: async () => ORG,
    },
    alertGate: createRqlGate(1),
  });
});
beforeEach(async () => {
  now = new Date(Math.floor(Date.now() / 1000) * 1000);
  runs = 0;
  await pglite.exec("delete from alert_rules");
  await ch.telemetry.client.command({ query: "TRUNCATE TABLE traces" });
});
after(async () => {
  await ch.drop();
  await pglite.close();
});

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

test("an alert rule fires from rows in ClickHouse", async () => {
  const id = await rule();
  await failedTraceInClickHouse();
  await failedTraceInClickHouse();

  const result = await evaluateAlerts({ now: () => now }, db);
  assert.equal(result.failed, 0);
  const stored = await store.getAlertRule(PROJECT, id, db);
  assert.deepEqual([stored?.state, stored?.lastValue, stored?.lastError], ["alerting", 2, null]);
  assert.equal(runs, 1);
});

test("an alert rule with no matching row in ClickHouse does not fire", async () => {
  const id = await rule();
  await evaluateAlerts({ now: () => now }, db);
  const stored = await store.getAlertRule(PROJECT, id, db);
  assert.deepEqual([stored?.state, stored?.lastValue], ["ok", 0]);
});
