import assert from "node:assert/strict";
import { test } from "node:test";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import {
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { fresh, times } from "@/lib/readings/trace-signals/signals/test-fixtures";
import { loadReadingCoverage } from "@/lib/views/health/coverage-load";
import { loadLedgerFacts } from "@/lib/views/health/ledger-facts-query";

/**
 * FCI-99: with a source, the building state and the coverage count that source's turns only, so
 * a source under the floor says how many of its own runs there are.
 */

const NOW = new Date("2026-09-02T00:00:00Z");

async function seeded() {
  const { client, db } = await setupDb();
  await seedLedger(
    client,
    db,
    times(10, () => fresh().search(["a"]).invoke("a")),
  );
  await client.exec(`
    with ranked as (select id, row_number() over (order by id) as n from trace_turns)
    update trace_turns t set agent_key = case when r.n <= 3 then 'planner' end
    from ranked r where r.id = t.id
  `);
  return db;
}

test("the ledger facts of a source count only its turns", async () => {
  const db = await seeded();
  const all = await loadLedgerFacts(PROJECT_ID, { now: NOW, windowDays: 30 }, db);
  const planner = await loadLedgerFacts(
    PROJECT_ID,
    { now: NOW, windowDays: 30, source: { agentKey: "planner" } },
    db,
  );
  const nobody = await loadLedgerFacts(
    PROJECT_ID,
    { now: NOW, windowDays: 30, source: { mcpServer: "none" } },
    db,
  );

  assert.equal(all.windows[30].closed, 10);
  assert.equal(planner.windows[30].closed, 3);
  assert.equal(planner.unreadClosed, 3);
  assert.equal(nobody.windows[30].closed, 0);
  assert.equal(nobody.newestDay, null);
});

test("the coverage of a source counts only its turns", async () => {
  const db = await seeded();
  const run = {
    readAt: NOW,
    windowDays: 30,
    turnsScanned: 1,
    mix: { declared: 0, inferred: 10, otlp: 0 },
  };
  const read = db as unknown as BoundReadDb;
  const all = await loadReadingCoverage(PROJECT_ID, run, NOW, read);
  const planner = await loadReadingCoverage(PROJECT_ID, run, NOW, read, { agentKey: "planner" });

  assert.equal(all.runsInWindow, 10);
  assert.equal(planner.runsInWindow, 3);
});
