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
import { abilityFixId, abilitySubject } from "@/lib/views/fixes/ability-fixes";
import { loadAbilityFixes } from "@/lib/views/fixes/ability-load";
import { liveArchiveDeps, setFixArchived } from "@/lib/views/fixes/archive";
import { setSessionIssueArchivedBySubject } from "@/lib/views/health/session-issues/stored";
import { loadTaskIssues } from "@/lib/views/health/task-issues/load";
import { loadAbilityGroups } from "./load";

/** The missing abilities of a window, from the stored tasks and the captured replies. */

const BASE = Date.parse("2026-09-03T09:00:00Z");
const NOW = new Date(BASE + 6 * 3_600_000);

const SAID: ReadonlyArray<readonly [times: number, ask: string, reply: string]> = [
  [5, "Book a lift for Thursday.", "I can't book lifts for Acme Tower. Please ask Maria."],
  [2, "Cancel the plan.", "I can't cancel the plan BP-4431. Please ask an admin."],
  [6, "Do it.", "I can't do that. Please ask an admin."],
];

test("abilities, the other things and the ones below the minimum add up to the could_not_do tasks", async () => {
  const { client, db } = await setupDb();
  const turns = SAID.flatMap(([times, ask, reply]) =>
    Array.from({ length: times }, () => ({ ask, reply })),
  );
  await seedLedger(
    client,
    db,
    turns.map((_, n) =>
      fresh({
        session: `s-a${n}`,
        turnId: `a${n}`,
        traceId: `tr-a${n}`,
        start: BASE + n * 120_000,
      }).invoke("get_project"),
    ),
  );
  for (const [n, { ask, reply }] of turns.entries())
    await client.query(
      `insert into events (project_id, received_at, occurred_at, trace_id, payload) values ($1::uuid, $2::timestamptz, $2::timestamptz, $3, $4::jsonb)`,
      [
        PROJECT_ID,
        new Date(BASE + n * 120_000 + 60_000).toISOString(),
        `tr-a${n}`,
        JSON.stringify({
          messages: [
            { role: "user", content: ask },
            { role: "assistant", content: [{ type: "text", text: reply }] },
          ],
        }),
      ],
    );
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
  const stored = await client.query<{ n: number }>(
    `select count(*)::int as n from trace_task_outcomes where reason = 'could_not_do'`,
  );
  const signals = () =>
    client.query(`select id, kind, status, severity from trace_signals order by id`);
  const before = (await signals()).rows;

  const page = { list: { view: "issues" as const, rows: [] }, capped: null };
  const { abilities: read } = await loadTaskIssues({
    page,
    projectId: PROJECT_ID,
    windowDays: 7,
    mayRead: true,
    now: NOW,
    db: db as never,
  });
  assert.equal(read.partial, false);
  assert.deepEqual(
    read.rows.map((row) => [row.ability, row.tasks, row.sessions]),
    [
      ["book lifts", 5, 5],
      [null, 6, 6],
    ],
  );
  assert.deepEqual(read.belowMinimum, { tasks: 2, abilities: 1 });
  const listed = read.rows.reduce((sum, row) => sum + row.tasks, 0);
  assert.equal(listed + read.belowMinimum.tasks, stored.rows[0]?.n);
  assert.equal(/acme|maria|4431|thursday/i.test(JSON.stringify(read)), false);

  // A reader without content access gets the counts and no word of a reply.
  const { abilities: withheld } = await loadTaskIssues({
    page,
    projectId: PROJECT_ID,
    windowDays: 7,
    mayRead: false,
    now: NOW,
    db: db as never,
  });
  assert.equal(/lift/i.test(JSON.stringify(withheld)), false);
  assert.deepEqual(
    withheld.rows.map((row) => [row.id, row.tasks]),
    read.rows.map((row) => [row.id, row.tasks]),
  );

  // Over the cap, the older tasks are counted without a name.
  const tasks = turns.map((_, n) => ({
    taskId: `t${n}`,
    sessionId: `s${n}`,
    turnIds: [],
    endedAt: new Date(BASE + n),
    result: "not_completed",
    reason: "could_not_do",
  }));
  const capped = await loadAbilityGroups({
    projectId: PROJECT_ID,
    tasks,
    db: db as never,
    limit: 3,
  });
  assert.equal(capped.partial, true);
  assert.equal(capped.grouped.groups[0]?.tasks.length, turns.length);

  // Its fix: open with what it can gain, archived and put back, then shipped and measured.
  const fixes = () => loadAbilityFixes(PROJECT_ID, 30, NOW, db as never);
  const issueId = read.rows[0]!.id;
  const [open] = (await fixes()).open;
  assert.equal(open?.row.id, issueId);
  assert.equal((await fixes()).open.length, 1);
  assert.ok((open?.gain?.completion?.to ?? 0) > (open?.gain?.completion?.from ?? 1));
  const archive = (archived: boolean) =>
    setFixArchived(
      {
        projectId: PROJECT_ID,
        enabled: true,
        archived,
        by: "user_1",
        now: NOW,
        ref: { kind: "ability_fix", subjectKey: abilitySubject(issueId) },
      },
      {
        ...liveArchiveDeps(),
        setSessionIssueArchivedBySubject: (...args) =>
          setSessionIssueArchivedBySubject(
            args[0],
            args[1],
            args[2],
            args[3],
            args[4],
            db as never,
          ),
      },
    );
  assert.equal((await archive(true)).ok, true);
  const put = await fixes();
  assert.equal(put.open.length, 0);
  assert.deepEqual(
    put.archived.map((fix) => fix.title),
    ["Build a tool to book lifts"],
  );
  assert.equal((await archive(false)).ok, true);
  assert.equal((await fixes()).open.length, 1);
  await client.query(
    `insert into fix_shipments (project_id, fix_id, version, shipped_by, shipped_at) values ($1::uuid, $2, 'v2', 'user_1', $3::timestamptz)`,
    [PROJECT_ID, abilityFixId(issueId), new Date(BASE + 5 * 120_000).toISOString()],
  );
  const shipped = await fixes();
  assert.equal(shipped.open.length, 0);
  assert.equal(shipped.applied[0]?.measured.before?.times, 5);
  assert.equal(shipped.applied[0]?.measured.since?.times, 0);
  assert.equal(shipped.applied[0]?.measured.verdict, "early");

  // The Health score's own rows are never written.
  assert.deepEqual((await signals()).rows, before);
  await client.close();
});
