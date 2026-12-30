import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import { createEvalsDb } from "@/lib/views/evals/tests/support";
import type { JudgeEngine } from "@/lib/views/scorers/judge";
import { createScorer, scoredTraceIds, setScorerEnabled } from "@/lib/views/scorers/store";
import { sweepScorers } from "@/lib/views/scorers/sweep";
import { judgeDraft } from "@/lib/views/scorers/test-support";
import {
  type LiveScoringDeps,
  projectsWithPartOn,
  quotaAt,
  scoreLiveTasks,
  TICK_TASKS,
} from "../live-scoring";
import { monthBudget } from "../month-budget";
import { harnessLiveTasks, harnessSettings } from "../schema";
import { LIVE_TASKS_A_DAY } from "../thresholds";
import { seedRules } from "./test-support";

const HOUR_MS = 3_600_000;
const DAY = "2026-11-20";
const at = (time: string) => new Date(`${DAY}T${time}Z`);
let setups = 0;

/** Each setup has a project of its own: the ClickHouse of the test process keeps the earlier traces. */
async function setup({ on = true } = {}) {
  setups += 1;
  const projectId = `44444444-4444-4444-8444-${String(setups).padStart(12, "0")}`;
  const { db, client } = await createEvalsDb();
  await client.exec(`insert into projects (id, organization_id, name, slug)
    values ('${projectId}', '22222222-2222-4222-8222-222222222222', 'Live', 'live')`);
  if (on) {
    const onSince = new Date(at("00:00:00").getTime() - 48 * HOUR_MS);
    await db
      .insert(harnessSettings)
      .values({ projectId, playbook: true, monthlyLimitUsd: 25, onSince, updatedBy: "user_1" });
  }
  let now = at("23:59:59");
  let engine: JudgeEngine | null = null;
  const deps: LiveScoringDeps = {
    db,
    client: telemetryReadClient,
    now: () => now,
    engine: async () => engine,
    judge: { loadConversation: async () => ({ input: "Hi", output: "Hello", toolCalls: [] }) },
  };
  /** Live tasks that ended an hour before `from`. */
  const tasks = (count: number, from = at("12:00:00"), prefix = "t") =>
    seedTraceSummaries(
      Array.from({ length: count }, (_, index) => {
        const startedAt = new Date(from.getTime() - HOUR_MS);
        return {
          projectId,
          traceId: `${prefix}${index}`,
          startedAt,
          durationMs: 500,
          hasError: false,
          inputTokens: 1,
          outputTokens: 1,
          costUsd: "0",
          spansMaxReceivedAt: startedAt,
          updatedAt: startedAt,
        };
      }),
    );
  const tick = () => scoreLiveTasks(projectId, deps);
  const chosen = async (): Promise<string[]> =>
    (await db.select().from(harnessLiveTasks).where(eq(harnessLiveTasks.projectId, projectId)))
      .map(({ traceId }: { traceId: string }) => traceId)
      .sort();
  return {
    db,
    projectId,
    deps,
    tasks,
    tick,
    chosen,
    rules: (names?: string[]) => seedRules(db, names, {}, { projectId }),
    setNow: (date: Date) => {
      now = date;
    },
    setEngine: (next: JudgeEngine | null) => {
      engine = next;
    },
  };
}

test("the tasks of a day are spread over it, from the time that a part went on", () => {
  const before = new Date("2026-11-01T00:00:00Z");
  assert.equal(quotaAt(at("00:00:00"), before), 0);
  assert.equal(quotaAt(at("12:00:00"), before), LIVE_TASKS_A_DAY / 2);
  assert.equal(quotaAt(at("23:59:59.999"), before), LIVE_TASKS_A_DAY - 1);
  assert.equal(quotaAt(at("12:00:00"), at("06:00:00")), LIVE_TASKS_A_DAY / 4);
});

test("no more than 200 tasks a day are scored, the same ones for each rule", async () => {
  const t = await setup();
  const rules = await t.rules();
  await t.tasks(260);
  t.setNow(at("01:12:00"));
  await t.tasks(20, at("01:00:00"), "early");
  assert.equal((await t.tick()).chosen, 10, "a twentieth of the day is over");
  assert.equal((await t.tick()).chosen, 0);
  t.setNow(at("23:59:59.999"));
  for (let n = 0; n < LIVE_TASKS_A_DAY / TICK_TASKS + 2; n++) await t.tick();
  const chosen = await t.chosen();
  assert.equal(chosen.length, LIVE_TASKS_A_DAY - 1);
  const all = [...Array(260).keys()].map((n) => `t${n}`);
  const early = [...Array(20).keys()].map((n) => `early${n}`);
  for (const rule of rules) {
    assert.deepEqual([...(await scoredTraceIds(rule, [...all, ...early], t.db))].sort(), chosen);
  }
});

test("no task is scored with both parts off, or with too few approved rules", async () => {
  const off = await setup({ on: false });
  await off.rules();
  await off.tasks(5);
  assert.deepEqual(await projectsWithPartOn(off.db), []);
  assert.deepEqual(await off.tick(), { chosen: 0, scores: 0 });
  assert.deepEqual(await off.chosen(), []);

  const few = await setup();
  const [first] = await few.rules();
  await few.tasks(5);
  assert.deepEqual(await projectsWithPartOn(few.db), [few.projectId]);
  assert.ok(first);
  await setScorerEnabled(few.projectId, first, false, "user_1", few.db);
  assert.deepEqual(await few.tick(), { chosen: 0, scores: 0 });
});

test("a task that the project's own scorer scored is not scored again", async () => {
  const t = await setup();
  const id = await createScorer(t.projectId, judgeDraft(), "user_1", t.db);
  await t.rules(["One", "Two"]);
  await t.tasks(4);
  let asked = 0;
  const engine: JudgeEngine = {
    model: "judge",
    usdPerInputToken: 1e-7,
    ask: async () => {
      asked += 1;
      return { answer: { choice: "pass", confidence: 0.9 }, inputTokens: 1_000 };
    },
  };
  t.setEngine(engine);
  await t.db.execute(
    `update trace_scorers set cursor_at = '2026-11-19', created_at = '2026-11-19'`,
  );
  await sweepScorers({ judge: { ...t.deps.judge, engine } }, t.db);
  const own = await scoredTraceIds(id, ["t0", "t1", "t2", "t3"], t.db);
  assert.equal(own.size, 4);
  assert.equal(asked, 4);
  assert.deepEqual(await t.tick(), { chosen: 4, scores: 0 });
  assert.equal(asked, 4, "no judge call is paid twice");
  assert.equal((await monthBudget(t.projectId, at("12:00:00"), t.db)).scoringUsd, 0);
});

test("the judge calls count in the month, and with the limit used no call is made until there is room", async () => {
  const t = await setup();
  await createScorer(t.projectId, judgeDraft(), "user_1", t.db);
  await t.rules(["One", "Two"]);
  await t.tasks(3);
  assert.deepEqual(await t.tick(), { chosen: 0, scores: 0 }, "no judge: the tasks wait");
  let asked = 0;
  t.setEngine({
    model: "judge",
    usdPerInputToken: 1e-6,
    ask: async () => {
      asked += 1;
      return { answer: { choice: "fail", confidence: 0.9 }, inputTokens: 1_000 };
    },
  });
  const limit = (monthlyLimitUsd: number) =>
    t.db
      .update(harnessSettings)
      .set({ monthlyLimitUsd })
      .where(eq(harnessSettings.projectId, t.projectId));
  await limit(0);
  assert.deepEqual(await t.tick(), { chosen: 3, scores: 6 }, "the two checks are free");
  assert.equal(asked, 0);
  await limit(25);
  assert.deepEqual(await t.tick(), { chosen: 0, scores: 3 });
  assert.equal(asked, 3);
  const { scoringUsd } = await monthBudget(t.projectId, at("12:00:00"), t.db);
  assert.equal(scoringUsd.toFixed(4), "0.0030", "what the calls cost, not what was held");
  assert.deepEqual(await t.tick(), { chosen: 0, scores: 0 });
});
