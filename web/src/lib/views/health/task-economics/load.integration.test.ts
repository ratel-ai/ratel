import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTaskEconomics } from "@/lib/views/health/task-economics/load";
import {
  NOW,
  PROJECT_ID,
  seededTaskEconomics as seeded,
} from "@/lib/views/health/task-economics/test-support";

/**
 * The loader over a migrated database: a signal run writes the task rows,
 * the test prices them and places some in an intent, and the loader's days
 * and intents add up to its totals, which equal a plain count of the rows.
 */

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
  // The averages: the tool calls of a plain walk over each task's turns, and $0.50 a priced task.
  const calls = await client.query<{ status: string; n: number }>(
    `select t.result as status, count(*)::int as n
       from trace_task_outcomes t cross join unnest(t.turn_ids) as turn(id)
       join trace_turn_steps s on s.turn_id = turn.id and s.kind = 'invoke'
      group by t.result`,
  );
  const callsOf = new Map(calls.rows.map((row) => [row.status, row.n]));
  assert.ok((callsOf.get("not_completed") ?? 0) > 0, "the fixture calls tools");
  for (const row of report.averages) {
    assert.equal(row.tasks, byResult.get(row.status) ?? 0);
    assert.equal(
      row.toolCalls,
      row.tasks === 0 ? null : (callsOf.get(row.status) ?? 0) / row.tasks,
      row.status,
    );
    if (row.tasks > 0) assert.ok(Math.abs((row.costUsd ?? 0) - 0.5) < 1e-9, row.status);
  }
  assert.equal(report.change, null, "no previous window");
  const [withResult] = (
    await client.query<{ n: number }>(
      `select count(distinct session_id)::int as n from trace_task_outcomes where result <> 'unknown'`,
    )
  ).rows;
  assert.equal(report.sessions?.withResult, withResult?.n);
  assert.ok((report.sessions?.seen ?? 0) >= (withResult?.n ?? 0) && (withResult?.n ?? 0) > 0);
  assert.equal(report.modelChecked, 0, "the fixture has no model");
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
