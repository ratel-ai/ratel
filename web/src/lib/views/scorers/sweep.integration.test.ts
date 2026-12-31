import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import { writeTurnTracesToClickHouse } from "@/lib/ledger/turns/clickhouse-write";
import {
  seedSpans,
  seedTraceEvents,
  seedTraceSummaries,
} from "@/lib/platform/clickhouse/seed/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { repriceStored, repriceUnpriced } from "@/lib/synthesis/model-pricing/reprice";
import type { TraceSummaryRow } from "@/lib/synthesis/traces/clickhouse-write";
import { scorerSweepStep } from "./register";
import { attachScorer, createScorer, detachScorer, getScorer, latestScores } from "./store";
import { type SweepOptions, sweepScorers } from "./sweep";
import { checkDraft } from "./test-support";
import { countMatchingTraces } from "./traces";

const ORG = "22222222-2222-4222-8222-222222222222";
/**
 * Each setup has projects of its own: the test process's ClickHouse keeps the traces of the
 * earlier tests, which reuse trace ids.
 */
let PROJECT = "11111111-1111-4111-8111-111111111111";
let OTHER_PROJECT = "33333333-3333-4333-8333-333333333333";
let setups = 0;
const on: SweepOptions = {};

test("a trace is scored once, only after its summary settled", async () => {
  const { client, db, add, scored, touch } = await setup();
  try {
    const id = await scorer(client, db);
    await add("settled", { ageS: 60 });
    await add("fresh", { ageS: 10 });
    const first = await sweepScorers(on, db);
    assert.deepEqual([first.scoresWritten, first.caughtUp], [1, true]);
    assert.deepEqual(await scored(id), ["settled"]);

    await touch({ ageS: 50 });
    await sweepScorers(on, db);
    assert.deepEqual(await scored(id), ["fresh", "settled"]);
    // A summary written again (a late span) does not change the stored result.
    await touch({ ageS: 46, durationMs: 9999 });
    const again = await sweepScorers(on, db);
    assert.deepEqual([again.tracesScanned, again.scoresWritten], [2, 0]);
    assert.ok((await latestScores(PROJECT, id, 10, db)).every((row) => row.passed));
  } finally {
    await client.close();
  }
});

test("a corrected cost does not make the sweep read an old trace again", async () => {
  for (const [stored, reprice] of [
    [null, repriceUnpriced],
    ["9.000000", repriceStored],
  ] as const) {
    const { client, db } = await setup();
    try {
      await scorer(client, db);
      const old = new Date(Date.now() - 7_200_000);
      const received = new Date(Date.now() - 60_000);
      await seedSpans([
        {
          id: `b0000000-0000-4000-8000-${String(setups).padStart(12, "0")}`,
          projectId: PROJECT,
          traceId: "repriced",
          spanId: "s1",
          name: "chat",
          kind: 1,
          spanClass: "llm_call",
          startedAt: old,
          endedAt: old,
          durationMs: 1,
          statusCode: 0,
          model: "gpt-4o",
          inputTokens: 1_000_000,
          outputTokens: 0,
          costUsd: stored,
          attributes: {},
          receivedAt: received,
        },
      ]);
      await seedTraceSummaries([
        {
          projectId: PROJECT,
          traceId: "repriced",
          startedAt: old,
          durationMs: 1,
          hasError: false,
          inputTokens: 1_000_000,
          outputTokens: 0,
          costUsd: stored ?? "0",
          spansMaxReceivedAt: received,
          updatedAt: received,
        },
      ]);
      const now: SweepOptions = { ...on, settleMs: 0 };
      assert.equal((await sweepScorers(now, db)).tracesScanned, 1);
      assert.equal((await reprice(db, { projectId: PROJECT })).spans, 1);
      assert.equal((await sweepScorers(now, db)).tracesScanned, 0);
    } finally {
      await client.close();
    }
  }
});

test("the filter, the sample and the creation time limit the traces; a second sweep adds nothing", async () => {
  const { client, db, add, scored } = await setup();
  try {
    const filtered = await scorer(client, db, { filter: { models: ["gpt-a"] } });
    const sampled = await scorer(client, db, { sampleRate: 50 });
    for (let n = 0; n < 400; n++)
      await add(`t${n}`, { ageS: 60, models: n < 10 ? ["gpt-a"] : ["gpt-b"] });
    await add("old", { ageS: 60, receivedAgeS: 7200, models: ["gpt-a"] });
    await add("other", { ageS: 60, project: OTHER_PROJECT, models: ["gpt-a"] });

    await sweepScorers({ ...on, batchSize: 37 }, db);
    assert.equal((await scored(filtered)).length, 10);
    const taken = await scored(sampled);
    assert.ok(taken.length > 160 && taken.length < 240, `${taken.length} of 400`);

    await client.exec("update trace_scorers set cursor_at = now() - interval '1 hour'");
    const second = await sweepScorers(on, db);
    assert.ok(second.tracesScanned > 0);
    assert.equal(second.scoresWritten, 0);
    assert.deepEqual(await scored(sampled), taken);
  } finally {
    await client.close();
  }
});

test("a root attribute is read, and a missing one is skipped", async () => {
  const { client, db, add, scored } = await setup();
  try {
    const id = await scorer(client, db, {
      config: { path: "attributes.user.plan", op: "eq", value: "pro" },
    });
    await add("with", { ageS: 60, attributes: { "user.plan": "pro" } });
    await add("without", { ageS: 60, attributes: {} });
    const result = await sweepScorers(on, db);
    assert.deepEqual([result.scoresWritten, result.skipped], [1, 1]);
    assert.deepEqual(await scored(id), ["with"]);
  } finally {
    await client.close();
  }
});

test("a scorer scoped to a task scores only the traces of that task's turns, once each turn has its task", async () => {
  const { client, db, add, scored, turn, reading, touch, placed } = await setup();
  try {
    const scoped = await scorer(client, db, { tasks: ["task-a"] });
    const all = await scorer(client, db);
    for (const id of ["otlp-a", "steps-a", "otlp-b", "no-task", "no-turn"])
      await add(id, { ageS: 7200, receivedAgeS: 60 });
    await add("other", { ageS: 7200, receivedAgeS: 60, project: OTHER_PROJECT });
    await client.exec(
      "update trace_scorers set cursor_at = now() - interval '3 hours'; update trace_scorers set created_at = now() - interval '3 hours'",
    );
    await turn({ key: "otlp:otlp-a" });
    await turn({ key: "declared:1", stepTraces: ["steps-a"] });
    await turn({ key: "otlp:otlp-b" });
    await turn({ key: "otlp:no-task" });
    await turn({ key: "otlp:other", project: OTHER_PROJECT });

    // No turn has a task before a signal run: the scoped scorer waits and loses nothing.
    await sweepScorers(on, db);
    assert.deepEqual(await scored(scoped), []);
    assert.equal((await scored(all)).length, 5);

    await client.exec(`
      update trace_turns set workflow_id = 'task-a' where turn_key in ('otlp:otlp-a', 'declared:1', 'otlp:other');
      update trace_turns set workflow_id = 'task-b' where turn_key = 'otlp:otlp-b';
    `);
    await reading();
    await sweepScorers(on, db);
    assert.deepEqual(await scored(scoped), ["otlp-a", "steps-a"]);

    // A trace that the last run did not place yet waits for the next one.
    await add("late", { ageS: 60 });
    await turn({ key: "otlp:late" });
    await sweepScorers(on, db);
    await client.exec("update trace_turns set workflow_id = 'task-a' where turn_key = 'otlp:late'");
    await placed();
    await sweepScorers(on, db);
    assert.deepEqual(await scored(scoped), ["otlp-a", "steps-a"]);
    await touch({ ageS: 7200 }, "late");
    await client.exec("update trace_scorers set cursor_at = now() - interval '3 hours'");
    await sweepScorers(on, db);
    assert.deepEqual(await scored(scoped), ["late", "otlp-a", "steps-a"]);
    assert.equal(
      await countMatchingTraces(PROJECT, { filter: {}, tasks: ["task-a"] }, new Date(0), db),
      3,
    );
  } finally {
    await client.close();
  }
});

test("a scorer attached to two tasks scores both and no other; detach stops new scores for that task", async () => {
  const { client, db, add, scored, turn, reading } = await setup();
  try {
    const id = await scorer(client, db, { tasks: ["task-a"] });
    assert.equal(await attachScorer(PROJECT, id, "task-b", "u1", db), true);
    const place = async (round: number) => {
      for (const task of ["a", "b", "c"]) {
        await add(`${task}${round}`, { ageS: 7200, receivedAgeS: 60 });
        await turn({ key: `otlp:${task}${round}` });
        await client.exec(
          `update trace_turns set workflow_id = 'task-${task}' where turn_key = 'otlp:${task}${round}'`,
        );
      }
      await client.exec(
        "update trace_scorers set cursor_at = now() - interval '3 hours', created_at = now() - interval '3 hours'",
      );
      await reading();
      await sweepScorers(on, db);
    };
    await place(1);
    assert.deepEqual(await scored(id), ["a1", "b1"]);

    assert.equal(await detachScorer(PROJECT, id, "task-b", "u1", db), true);
    assert.equal(await detachScorer(PROJECT, id, "task-b", "u1", db), false);
    await place(2);
    assert.deepEqual(await scored(id), ["a1", "a2", "b1"]);

    // Without a task left it scores nothing: it does not fall back to every trace.
    await detachScorer(PROJECT, id, "task-a", "u1", db);
    assert.deepEqual((await getScorer(PROJECT, id, db))?.tasks, []);
    await place(3);
    assert.deepEqual(await scored(id), ["a1", "a2", "b1"]);

    await attachScorer(PROJECT, id, "task-c", "u1", db);
    await place(4);
    assert.deepEqual(await scored(id), ["a1", "a2", "b1", "c1", "c2", "c3", "c4"]);
    assert.equal(await attachScorer(OTHER_PROJECT, id, "task-a", "u1", db), false);
  } finally {
    await client.close();
  }
});

test("a sweep stops at its time budget and the next one continues from the cursor", async () => {
  const { client, db, add, scored } = await setup();
  try {
    const id = await scorer(client, db);
    for (let n = 0; n < 10; n++) await add(`t${n}`, { ageS: 60 });
    let clock = 0;
    const tick = () => {
      clock += 10;
      return clock;
    };
    const limited = { ...on, batchSize: 3, timeBudgetMs: 20, now: tick };
    const first = await sweepScorers(limited, db);
    assert.deepEqual([first.tracesScanned, first.caughtUp], [3, false]);
    assert.equal((await scored(id)).length, 3);
    const rest = await sweepScorers({ ...on, batchSize: 3 }, db);
    assert.deepEqual([rest.tracesScanned, rest.caughtUp], [7, true]);
    assert.equal((await scored(id)).length, 10);
  } finally {
    await client.close();
  }
});

test("with the scorer disabled, nothing is written and no cursor moves", async () => {
  const { client, db, add, scored } = await setup();
  try {
    const id = await scorer(client, db);
    const disabled = await scorer(client, db, { enabled: false });
    await add("t", { ageS: 60 });
    const before = await client.query("select cursor_at from trace_scorers where id = $1", [
      disabled,
    ]);
    await sweepScorers(on, db);
    assert.deepEqual(
      (await client.query("select cursor_at from trace_scorers where id = $1", [disabled])).rows,
      before.rows,
    );
    assert.equal((await scored(id)).length, 1);
    assert.equal((await scored(disabled)).length, 0);
  } finally {
    await client.close();
  }
});

test("one scorer that fails does not stop the others", async () => {
  const { client, db, add, scored } = await setup();
  try {
    const bad = await scorer(client, db, { name: "bad" });
    const good = await scorer(client, db);
    await add("t", { ageS: 60 });
    // The scores go to ClickHouse: the bad scorer's batch fails where it moves its cursor.
    await client.exec(`
      create function refuse() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$;
      create trigger refuse before update of cursor_at on trace_scorers for each row when (new.id = '${bad}') execute function refuse();
    `);
    const result = await sweepScorers(on, db);
    assert.equal(result.failedScorers, 1);
    assert.deepEqual([await scored(bad), await scored(good)], [[], ["t"]]);
  } finally {
    await client.close();
  }
});

test("the step emits one event per sweep that did work", async () => {
  const events: string[] = [];
  const track = async (event: string) => {
    events.push(event);
  };
  const idle = {
    scorers: 1,
    tracesScanned: 0,
    scoresWritten: 0,
    skipped: 0,
    failedScorers: 0,
    budgetSkips: [],
    caughtUp: true,
    lockContended: false,
  };
  const step = scorerSweepStep(async () => idle, track);
  assert.equal(step.phase, "after");
  await step.run();
  assert.deepEqual(events, []);
  await scorerSweepStep(async () => ({ ...idle, tracesScanned: 3 }), track).run();
  const skip = { projectId: PROJECT, scorerId: "s", traces: 2 };
  await scorerSweepStep(
    async () => ({ ...idle, tracesScanned: 2, budgetSkips: [skip] }),
    track,
  ).run();
  assert.deepEqual(events, [
    "feature.scorers.swept",
    "feature.scorers.swept",
    "feature.scorers.judge_skipped",
  ]);
});

async function scorer(
  client: { exec(sql: string): Promise<unknown> },
  db: ReturnType<typeof getDb>,
  overrides: Parameters<typeof checkDraft>[0] = {},
) {
  const id = await createScorer(PROJECT, checkDraft(overrides), "u1", db);
  await client.exec(
    `update trace_scorers set cursor_at = now() - interval '1 hour', created_at = now() - interval '1 hour' where id = '${id}'`,
  );
  return id;
}

async function setup() {
  setups += 1;
  PROJECT = `11111111-1111-4111-8111-${String(setups).padStart(12, "0")}`;
  OTHER_PROJECT = `33333333-3333-4333-8333-${String(setups).padStart(12, "0")}`;
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Test', 'test');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'Agent', 'agent'),
      ('${OTHER_PROJECT}', '${ORG}', 'Other', 'other');
  `);
  const db = drizzle(client, { schema }) as unknown as ReturnType<typeof getDb>;
  const summaries = new Map<string, TraceSummaryRow>();
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1000);
  const add = async (
    traceId: string,
    trace: {
      ageS: number;
      receivedAgeS?: number;
      project?: string;
      models?: string[];
      attributes?: Record<string, unknown>;
    },
  ) => {
    const project = trace.project ?? PROJECT;
    const row: TraceSummaryRow = {
      projectId: project,
      traceId,
      startedAt: new Date(),
      durationMs: 500,
      hasError: false,
      inputTokens: 1,
      outputTokens: 1,
      costUsd: "0",
      models: trace.models ?? [],
      spansMaxReceivedAt: ago(trace.receivedAgeS ?? trace.ageS),
      updatedAt: ago(trace.ageS),
    };
    summaries.set(`${project}/${traceId}`, row);
    await seedTraceSummaries([row]);
    if (trace.attributes)
      await seedSpans([
        {
          projectId: project,
          traceId,
          spanId: "root",
          name: "run",
          kind: 1,
          spanClass: "agent",
          startedAt: new Date(),
          endedAt: new Date(),
          durationMs: 500,
          statusCode: 0,
          attributes: trace.attributes,
        } as NewOtelSpan & { projectId: string },
      ]);
  };
  /** The summaries written again (a late span): of every trace of the project, or of one. */
  const touch = async (change: { ageS: number; durationMs?: number }, traceId?: string) => {
    const rows = [...summaries.values()].filter(
      (row) => row.projectId === PROJECT && (traceId === undefined || row.traceId === traceId),
    );
    for (const row of rows) {
      row.updatedAt = ago(change.ageS);
      if (change.durationMs !== undefined) row.durationMs = change.durationMs;
    }
    await seedTraceSummaries(rows);
  };
  const turn = async (input: { key: string; project?: string; stepTraces?: string[] }) => {
    const project = input.project ?? PROJECT;
    const { rows } = await client.query<{ id: string }>(
      `insert into trace_turns (project_id, session_id, turn_key, turn_source, lane, status, started_at, ended_at, last_received_at)
       values ($1, $2, $2, 'otlp', 'otlp', 'closed', now(), now(), now()) returning id`,
      [project, input.key],
    );
    for (const [index, traceId] of (input.stepTraces ?? []).entries()) {
      const event = crypto.randomUUID();
      await seedTraceEvents([
        {
          id: event,
          projectId: project,
          clientEventId: traceId,
          type: "invoke_end",
          occurredAt: new Date(),
          traceId,
          payload: {},
        },
      ]);
      await client.query(
        `insert into trace_turn_steps (turn_id, project_id, ordinal, kind, event_type, trace_event_id, occurred_at, received_at)
         values ($1, $2, $3, 'invoke', 'invoke_end', $4, now(), now())`,
        [rows[0]?.id, project, index + 1, event],
      );
    }
  };
  /** Each trace's task list in ClickHouse (`trace_tasks`), as the ledger writes it after its turns. */
  const placed = async () => {
    for (const project of [PROJECT, OTHER_PROJECT]) {
      const { rows } = await client.query<{ id: string }>(
        "select id from trace_turns where project_id = $1",
        [project],
      );
      await writeTurnTracesToClickHouse(
        db,
        project,
        rows.map((row) => row.id),
      );
    }
  };
  /** A completed signal run that read everything up to now, and the tasks it placed. */
  const reading = async () => {
    await placed();
    await client.exec(`insert into trace_signal_runs (project_id, trigger, status, window_days, window_start, window_end, ledger_through)
      values ('${PROJECT}', 'scheduled', 'completed', 7, now() - interval '7 days', now(), now())`);
  };
  const scored = async (scorerId: string) =>
    (await latestScores(PROJECT, scorerId, 1000, db)).map((row) => row.traceId).sort();
  return { client, db, add, scored, turn, reading, touch, placed };
}
