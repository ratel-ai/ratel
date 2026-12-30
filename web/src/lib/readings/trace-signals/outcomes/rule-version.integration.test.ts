import assert from "node:assert/strict";
import { test } from "node:test";
import { noAnswer } from "@/lib/readings/trace-signals/outcomes/endings/no-answer";
import {
  OUTCOME_RULE_VERSION,
  TASK_RULE_VERSION,
} from "@/lib/readings/trace-signals/outcomes/kinds";
import { type OutcomeRunDeps, recordOutcomes } from "@/lib/readings/trace-signals/outcomes/run";
import { computeProjectTraceSignals } from "@/lib/readings/trace-signals/signals/compute-job";
import {
  type Db,
  jobDeps,
  outcomeTestDeps,
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { fresh } from "@/lib/readings/trace-signals/signals/test-fixtures";

/**
 * Rule version 4 is the silent causes: a turn whose calls worked can still
 * fail, or be in doubt. A turn row read under version 3 called such a turn
 * completed; the next reading reads it again and writes what the rules say now.
 */

const BASE = Date.parse("2026-09-03T09:00:00Z");
const NOW = new Date(BASE + 3_600_000);

function read(db: Db, over: Partial<OutcomeRunDeps> = {}) {
  return computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "manual" },
    {
      ...jobDeps(db, NOW),
      recordOutcomes: (projectId, input, budget) =>
        recordOutcomes(
          projectId,
          input,
          outcomeTestDeps(db, budget, { endingsSwitch: async () => true, ...over }),
        ),
    },
  );
}

test("the silent causes are rule version 4 of the turn rows; the task rows are 6, with their cost", () => {
  assert.equal(OUTCOME_RULE_VERSION, 6);
  assert.equal(TASK_RULE_VERSION, 8);
});

test("a turn row of rule version 3 is read again: the refusal it called completed is now in doubt", async () => {
  const { client, db } = await setupDb();
  const refused = fresh({ session: "s-v", turnId: "v1", traceId: "tr-v1", start: BASE }).invoke(
    "get_project",
  );
  await seedLedger(client, db, [refused]);
  await client.query(
    `insert into events (project_id, received_at, occurred_at, trace_id, payload) values ($1::uuid, $2::timestamptz, $2::timestamptz, $3, $4::jsonb)`,
    [
      PROJECT_ID,
      new Date(BASE + 200_000).toISOString(),
      "tr-v1",
      JSON.stringify({
        messages: [
          { role: "user", content: "Book a boom lift for Thursday." },
          {
            role: "assistant",
            content: [
              { type: "text", text: "I can't book rentals: there's no rental tool connected." },
            ],
          },
        ],
      }),
    ],
  );
  // Version 3 had only no_answer and answer_cut: the refusal reads as a completed turn and task.
  await read(db, { endingReaders: [noAnswer] });
  const rows = () =>
    client.query<{ result: string | null; doubt: string | null; rule_version: number }>(
      `select result, doubt, rule_version from trace_turn_outcomes`,
    );
  assert.deepEqual(
    (await rows()).rows.map((row) => [row.result, row.doubt]),
    [["completed", null]],
  );
  await client.query(`update trace_turn_outcomes set rule_version = 3`);
  await client.query(`update trace_task_outcomes set rule_version = 4`);

  await read(db);
  assert.deepEqual(
    (await rows()).rows.map((row) => [row.result, row.doubt, row.rule_version]),
    [["completed", "could_not_do", OUTCOME_RULE_VERSION]],
  );
  const tasks = await client.query<{ result: string; cause: string | null; rule_version: number }>(
    `select result, cause, rule_version from trace_task_outcomes`,
  );
  assert.deepEqual(
    tasks.rows.map((row) => [row.result, row.cause, row.rule_version]),
    [["unknown", "could_not_do", TASK_RULE_VERSION]],
  );
  await client.close();
});
