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
import { fresh } from "@/lib/readings/trace-signals/signals/test-fixtures";

/**
 * A reply that only refuses, read end to end: the turns' replies and asks from
 * captured content, read in memory, and only the cause kept on the turn's row
 * and the task's. A partial answer and an alternative that worked stay
 * completed.
 */

const BASE = Date.parse("2026-09-03T09:00:00Z");
const NOW = new Date(BASE + 3_600_000);

test("a turn that looked something up and then refused, or found nothing, is in doubt, and its task unknown; a partial answer and an alternative are not", async () => {
  const { client, db } = await setupDb();
  const asked = (n: number, tool: string) =>
    fresh({
      session: `s-r${n}`,
      turnId: `r${n}`,
      traceId: `tr-r${n}`,
      start: BASE + n * 120_000,
    }).invoke(tool);
  await seedLedger(client, db, [
    asked(1, "get_project"),
    asked(2, "get_project"),
    asked(3, "create_ticket"),
    asked(4, "get_project"),
    asked(5, "get_project"),
  ]);
  const said = (n: number, ask: string, text: string) =>
    client.query(
      `insert into events (project_id, received_at, occurred_at, trace_id, payload) values ($1::uuid, $2::timestamptz, $2::timestamptz, $3, $4::jsonb)`,
      [
        PROJECT_ID,
        new Date(BASE + n * 120_000 + 60_000).toISOString(),
        `tr-r${n}`,
        JSON.stringify({
          messages: [
            { role: "user", content: ask },
            { role: "assistant", content: [{ type: "text", text }] },
          ],
        }),
      ],
    );
  await said(1, "Book a lift for Thursday.", "I can't book lifts. Purchasing handles rentals.");
  await said(
    2,
    "Book a lift and tell me the site's hours.",
    "I can't book lifts, but the site opens at 7.",
  );
  await said(3, "Book a lift.", "I can't book lifts. Purchasing handles ticket 12.");
  await said(4, "How do I book a lift?", "I can't book lifts. Purchasing handles rentals.");
  await said(5, "Look for open lift orders.", "I couldn't find open lift orders.");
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

  const turns = await client.query<{
    turn_key: string;
    result: string;
    cause: string | null;
    doubt: string | null;
  }>(
    `select t.turn_key, o.result, o.cause, o.doubt from trace_turn_outcomes o join trace_turns t on t.id = o.turn_id order by o.started_at`,
  );
  assert.deepEqual(
    turns.rows.map((row) => [row.turn_key, row.result, row.cause, row.doubt]),
    [
      ["declared:r1", "completed", null, "could_not_do"],
      ["declared:r2", "completed", null, null],
      ["declared:r3", "completed", null, null],
      ["declared:r4", "completed", null, null],
      ["declared:r5", "completed", null, "no_data"],
    ],
  );
  const tasks = await client.query<{ result: string; reason: string | null; cause: string | null }>(
    `select result, reason, cause from trace_task_outcomes order by started_at`,
  );
  assert.deepEqual(
    tasks.rows.map((row) => [row.result, row.reason, row.cause]),
    [
      ["unknown", null, "could_not_do"],
      ["completed", null, null],
      ["completed", null, null],
      ["completed", null, null],
      ["unknown", null, "no_data"],
    ],
  );
  // No words are kept on the rows.
  const stored = JSON.stringify([
    (await client.query(`select * from trace_turn_outcomes`)).rows,
    (await client.query(`select * from trace_task_outcomes`)).rows,
  ]);
  assert.equal(/lift|Purchasing/.test(stored), false);
  await client.close();
});
