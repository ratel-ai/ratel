import assert from "node:assert/strict";
import { test } from "node:test";
import { computeProjectTraceSignals } from "@/lib/readings/trace-signals/signals/compute-job";
import {
  jobDeps,
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { fresh, times } from "@/lib/readings/trace-signals/signals/test-fixtures";
import { loadTaskEconomics } from "@/lib/views/health/task-economics/load";

/**
 * The loader over a migrated database: a signal run writes the task rows,
 * the test prices them and places some in an intent, and the loader's days
 * and intents add up to its totals, which equal a plain count of the rows.
 */

const NOW = new Date("2026-09-03T00:00:00Z");
const BASE = Date.parse("2026-09-01T09:00:00Z");
const INTENT = "bbbbbbbb-0000-4000-8000-000000000001";

/** 24 sessions of one run: 0-15 work, 16-23 fail twice with nothing after. */
function fixtures() {
  return times(24, (i) => {
    const run = fresh({
      session: `s-${i.toString().padStart(2, "0")}`,
      start: BASE + i * 60_000,
    }).search(["find_task", "send_report"]);
    if (i < 16) return run.invoke("find_task");
    return run
      .invoke("send_report")
      .error("send_report")
      .invoke("send_report")
      .error("send_report");
  });
}

async function seeded() {
  const { client, db } = await setupDb();
  await seedLedger(client, db, fixtures());
  const result = await computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "manual" },
    jobDeps(db, NOW),
  );
  assert.equal(result.outcome, "completed");
  await client.exec(`
    -- Sessions 12-23 end a day later, so the window has two days with tasks.
    update trace_task_outcomes set ended_at = ended_at + interval '1 day' where session_id >= 's-12';
    -- Every task costs $0.50 and is priced, but sessions 0-3 have an unpriced call.
    update trace_task_outcomes set cost_usd = 0.5, tokens = 100, priced = session_id >= 's-04';
    -- Sessions 0-9 asked for one intent.
    insert into intent_clusters (id, project_id, level, label, children)
      values ('${INTENT}', '${PROJECT_ID}', 0, 'find a task', '[]'::jsonb);
    insert into intent_cluster_assignments (project_id, trace_event_id, cluster_id, kind, session_id, occurred_at)
    select s.project_id, s.trace_event_id, '${INTENT}'::uuid, 'search', t.session_id, s.occurred_at
      from trace_turn_steps s join trace_turns t on t.id = s.turn_id
     where s.kind = 'search' and s.ordinal = 1 and t.session_id < 's-10';
  `);
  return { client, db };
}

test("task economics: totals equal the rows, and the days and the intents add up to them", async () => {
  const { client, db } = await seeded();
  const counts = await client.query<{ result: string; tasks: number }>(
    `select result, count(*)::int as tasks from trace_task_outcomes group by result`,
  );
  const byResult = new Map(counts.rows.map((row) => [row.result, row.tasks]));
  const report = await loadTaskEconomics(PROJECT_ID, 7, { db, now: NOW, minTasks: 5 });

  const { totals } = report;
  assert.ok(totals.traffic > 0);
  assert.equal(totals.completed, byResult.get("completed") ?? 0);
  assert.equal(totals.friction, byResult.get("completed_after_friction") ?? 0);
  assert.equal(totals.failed, byResult.get("not_completed") ?? 0);
  assert.equal(totals.unknown, byResult.get("unknown") ?? 0);
  assert.ok(totals.failed > 0 && totals.successful > 0, "the fixture has both");

  const keys = [
    "traffic",
    "completed",
    "friction",
    "failed",
    "successful",
    "unknown",
    "pricedTasks",
    "pricedSuccessful",
  ] as const;
  const sumOf = (rows: ReadonlyArray<Record<(typeof keys)[number], number>>) =>
    Object.fromEntries(keys.map((key) => [key, rows.reduce((sum, row) => sum + row[key], 0)]));
  const expected = Object.fromEntries(keys.map((key) => [key, totals[key]]));
  assert.deepEqual(sumOf(report.days), expected, "the days add up to the totals");
  assert.deepEqual(
    sumOf(report.intents),
    { ...expected, unknown: 0 },
    "the intents add up to the totals (unknown tasks are in no intent)",
  );
  assert.equal(report.days.length, 7, "a 7-day window from UTC midnight touches 7 days");
  assert.equal(report.days.filter((day) => day.traffic > 0).length, 2);

  const named = report.intents.find((row) => row.label === "find a task");
  assert.equal(named?.traffic, 10);
  assert.ok(report.intents.some((row) => row.id === null && row.label === "No intent"));

  // Priced: sessions 4-23, $0.50 each, the failed ones included.
  assert.equal(totals.pricedTasks, totals.traffic - 4);
  assert.ok(Math.abs((totals.spendUsd ?? 0) - 0.5 * totals.pricedTasks) < 1e-9);
  assert.ok(
    Math.abs((totals.costPerSuccess ?? 0) - (0.5 * totals.pricedTasks) / totals.pricedSuccessful) <
      1e-9,
  );
  assert.equal(report.change, null, "no previous window");
  assert.equal(report.capped, false);
});

test("task economics: the intent split caps at the newest tasks and says so", async () => {
  const { db } = await seeded();
  const report = await loadTaskEconomics(PROJECT_ID, 7, { db, now: NOW, minTasks: 5, maxTasks: 5 });
  assert.equal(report.capped, true);
  assert.equal(
    report.intents.reduce((sum, row) => sum + row.traffic, 0),
    5,
  );
  assert.ok(report.notes.some((note) => note.kind === "intents_capped"));
});

test("task economics: the previous window of the same length is compared when both are big enough", async () => {
  const { client, db } = await seeded();
  // Sessions 0-9 ended a week earlier.
  await client.exec(
    `update trace_task_outcomes set ended_at = ended_at - interval '7 days' where session_id < 's-10'`,
  );
  const report = await loadTaskEconomics(PROJECT_ID, 7, { db, now: NOW, minTasks: 5 });
  assert.ok(report.previous);
  assert.ok(report.change);
  assert.equal(
    report.previous.traffic + report.totals.traffic,
    24 - report.totals.unknown - report.previous.unknown,
  );
  const tooFew = await loadTaskEconomics(PROJECT_ID, 7, { db, now: NOW, minTasks: 11 });
  assert.equal(tooFew.change, null);
  assert.ok(tooFew.notes.some((note) => note.kind === "no_comparison"));
});
