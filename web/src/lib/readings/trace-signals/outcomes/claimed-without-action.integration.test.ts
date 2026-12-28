import assert from "node:assert/strict";
import { test } from "node:test";
import { recordOutcomes } from "@/lib/readings/trace-signals/outcomes/run";
import { computeProjectTraceSignals } from "@/lib/readings/trace-signals/signals/compute-job";
import {
  jobDeps,
  outcomeTestDeps,
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { latestSignalRun } from "@/lib/readings/trace-signals/signals/queries";
import { fresh } from "@/lib/readings/trace-signals/signals/test-fixtures";

/**
 * A reply that claims an action no call made, read end to end: the turns'
 * replies from captured content (Postgres `events`, the events from
 * ClickHouse), and the claim read in memory. The words alone do not prove a
 * false claim, so the turn stands as its calls say and its task is `unknown`.
 */

const BASE = Date.parse("2026-09-03T09:00:00Z");
const NOW = new Date(BASE + 3_600_000);

test("a task whose reply claims an action of a kind no call made is unknown, not failed; no words are stored", async () => {
  const { client, db } = await setupDb();
  const claimed = fresh({ session: "s-c", turnId: "c1", traceId: "tr-c1", start: BASE }).invoke(
    "get_project",
  );
  const real = fresh({ after: claimed, turnId: "c2", traceId: "tr-c2", gapMs: 120_000 }).invoke(
    "archive_project",
  );
  await seedLedger(client, db, [claimed, real]);
  const reply = (trace: string, text: string) =>
    client.query(
      `insert into events (project_id, received_at, occurred_at, trace_id, payload) values ($1::uuid, $2::timestamptz, $2::timestamptz, $3, $4::jsonb)`,
      [
        PROJECT_ID,
        new Date(BASE + 200_000).toISOString(),
        trace,
        JSON.stringify({
          messages: [
            { role: "user", content: "[not sent]" },
            { role: "assistant", content: [{ type: "text", text }] },
          ],
        }),
      ],
    );
  await reply("tr-c1", "Archived Onboarding v2.");
  await reply("tr-c2", "Archived Onboarding 2024.");
  await computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "manual" },
    {
      ...jobDeps(db, NOW),
      recordOutcomes: (projectId, input, budget) =>
        recordOutcomes(
          projectId,
          input,
          outcomeTestDeps(db, budget, { endingsSwitch: async () => true }),
        ),
    },
  );

  const rows = await client.query<{
    turn_key: string;
    result: string | null;
    cause: string | null;
  }>(
    `select t.turn_key, o.result, o.cause from trace_turn_outcomes o join trace_turns t on t.id = o.turn_id order by o.started_at`,
  );
  assert.deepEqual(
    rows.rows.map((row) => [row.turn_key, row.result, row.cause]),
    [
      ["declared:c1", "completed", null],
      ["declared:c2", "completed", null],
    ],
  );
  const tasks = await client.query<{ result: string; reason: string | null }>(
    `select result, reason from trace_task_outcomes order by started_at`,
  );
  assert.deepEqual(tasks.rows, [
    { result: "unknown", reason: null },
    { result: "completed", reason: null },
  ]);
  const run = await latestSignalRun(PROJECT_ID, db);
  const fusion = (run?.summary as { outcomes?: { fusion?: Record<string, unknown> } })?.outcomes
    ?.fusion;
  assert.equal(fusion?.falseCompletions, 0);
  // The window has no model call, so only the loop reader had nothing to read.
  assert.deepEqual(fusion?.endingsUnread, ["looped_out"]);
  // No reply text is kept anywhere on the outcome rows.
  const stored = JSON.stringify((await client.query(`select * from trace_turn_outcomes`)).rows);
  assert.equal(stored.includes("Onboarding"), false);
  await client.close();
});
