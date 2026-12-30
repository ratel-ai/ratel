import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { judgeReading } from "@/lib/contracts/eval-judge-evidence";
import { seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { currentLogContext } from "@/lib/platform/logger";
import { assertCallsServingVendor } from "@/lib/readings/decisions/test-helpers";
import { organizationModelSpendSince } from "@/lib/views/eval-gate/store";
import {
  JUDGE_TEXT_CHARS,
  type JudgeDeps,
  type JudgeEngine,
  type JudgeQuestion,
  judgeQuestion,
  judgeTraces,
  maxJudgeCallUsd,
  resolveJudgeEngine,
} from "./judge";
import { createScorer, latestScores } from "./store";
import { MAX_JUDGE_ATTEMPTS, sweepScorers } from "./sweep";
import { checkDraft, judgeDraft, traceFixture } from "./test-support";
import type { JudgeConfig } from "./types";

const ORG = "22222222-2222-4222-8222-222222222222";
/** Each setup is a project of its own: the test process's ClickHouse keeps earlier tests' rows. */
let PROJECT = "11111111-1111-4111-8111-111111111111";
let setups = 0;
const NOW = new Date("2026-11-20T12:00:00Z");
const boolean: JudgeConfig = { prompt: "Is it polite?", output: "boolean" };
const numeric: JudgeConfig = { prompt: "How good is it?", output: "numeric" };
const loadConversation = async () => ({ input: "Hi", output: "Hello", toolCalls: [] });

test("a boolean maps to pass or fail, a number to 1 to 5, with the confidence", async () => {
  const { client, db } = await setup();
  try {
    const judge = async (config: JudgeConfig, choice: string) =>
      (
        await judgeTraces(
          PROJECT,
          config,
          [traceFixture()],
          { engine: fakeEngine(choice).engine, loadConversation },
          db,
        )
      )[0];
    const scored = (value: number, passed: boolean | null) => ({
      status: "scored",
      score: { value, passed, confidence: 0.8 },
    });
    assert.deepEqual(await judge(boolean, "pass"), scored(1, true));
    assert.deepEqual(await judge(boolean, "fail"), scored(0, false));
    for (const value of [1, 2, 3, 4, 5])
      assert.deepEqual(await judge(numeric, String(value)), scored(value, null));
    for (const [config, choice] of [
      [boolean, "5"],
      [numeric, "6"],
      [numeric, "refused"],
    ] as const)
      assert.deepEqual(await judge(config, choice), { status: "skipped", reason: "no_answer" });
  } finally {
    await client.close();
  }
});

test("the judge calls the vendor that serves the organization, and logs that one", async () => {
  const question = judgeQuestion(boolean, { input: "Hi", output: "Hello", toolCalls: [] });
  await assertCallsServingVendor(
    "scorer_judge",
    question.options[0],
    async ({ vendor, config, model }, fetchImpl) => {
      const engine = resolveJudgeEngine(vendor, { config, fetchImpl });
      assert.equal(engine?.model, model);
      assert.deepEqual((await engine?.ask(question))?.answer?.choice, "pass");
    },
  );
});

test("a judge from before the tool calls keeps its text: the start of the input and of the output", () => {
  const question = judgeQuestion(boolean, {
    input: "i".repeat(JUDGE_TEXT_CHARS + 5000),
    output: "o".repeat(JUDGE_TEXT_CHARS + 5000),
    toolCalls: [{ name: "open_ticket", arguments: {}, result: "T-1" }],
  });
  assert.equal(
    question.input,
    `Input of the run:\n${"i".repeat(JUDGE_TEXT_CHARS)}\n\nOutput of the run:\n${"o".repeat(JUDGE_TEXT_CHARS)}`,
  );
  assert.match(question.instructions, /Is it polite\?/);
  assert.deepEqual(
    judgeQuestion(numeric, { input: "", output: "x", toolCalls: [] }).options.map(({ id }) => id),
    ["1", "2", "3", "4", "5"],
  );
});

test("a judge that reads the tool calls gets the text of the judge of an eval, with each name and failure", () => {
  const run = {
    input: "Open a ticket",
    output: "Done.",
    toolCalls: [
      { name: "read_policy", arguments: { page: 1 }, result: "p".repeat(50_000) },
      { name: "open_ticket", arguments: { about: "refund" }, error: "timeout" },
    ],
  };
  const { input } = judgeQuestion({ ...boolean, reads: "tool_calls" }, run);
  assert.match(input, /read_policy\(\{"page":1\}\) -> p+ \[\d+ characters are missing here\] p+/);
  assert.ok(input.includes('open_ticket({"about":"refund"}) -> [failed] timeout'));
  const short = { ...run, toolCalls: run.toolCalls.slice(1) };
  assert.equal(
    judgeQuestion({ ...boolean, reads: "tool_calls" }, short).input,
    judgeReading({ ...short, earlierTurns: [], expectedOutput: null }).text,
  );
});

test("the most that a call can cost covers the longest text of each reading", () => {
  const long = "x".repeat(200_000);
  const run = {
    input: long,
    output: long,
    toolCalls: Array.from({ length: 900 }, (_, n) => ({
      name: `tool_${n}_${"n".repeat(200)}`,
      arguments: { long },
      error: long,
    })),
  };
  for (const reads of [undefined, "tool_calls"] as const) {
    const config = { ...boolean, ...(reads ? { reads } : {}) };
    const { instructions, input } = judgeQuestion(config, run);
    const most = maxJudgeCallUsd(config, { ...fakeEngine("pass").engine, usdPerInputToken: 1 });
    assert.ok(most * 2 >= instructions.length + input.length, `${reads}: ${input.length}`);
    assert.ok(input.length < (reads ? 24_500 : 16_100), String(input.length));
  }
});

test("without an engine, without content, or with the budget spent, no call is made", async () => {
  const { client, db } = await setup();
  try {
    const { engine, questions } = fakeEngine("pass");
    const run = (deps: Parameters<typeof judgeTraces>[3]) =>
      judgeTraces(PROJECT, boolean, [traceFixture()], { engine, loadConversation, ...deps }, db);
    assert.deepEqual(await run({ engine: null }), [{ status: "skipped", reason: "no_engine" }]);
    assert.deepEqual(await run({ loadConversation: async () => null }), [
      { status: "skipped", reason: "no_content" },
    ]);
    assert.deepEqual(await run({ dailyBudgetUsd: 0 }), [
      { status: "skipped", reason: "budget_spent" },
    ]);
    await client.exec(
      `insert into scorer_judge_spend (project_id, day, usd) values ('${PROJECT}', current_date, 10)`,
    );
    assert.deepEqual(await run({}), [{ status: "skipped", reason: "budget_spent" }]);
    assert.equal(questions.length, 0);
  } finally {
    await client.close();
  }
});

test("a model that costs nothing judges, with the budget spent too, and charges nothing", async () => {
  const { client, db } = await setup();
  try {
    await client.exec(
      `insert into scorer_judge_spend (project_id, day, usd) values ('${PROJECT}', current_date, 10)`,
    );
    const { engine, questions } = fakeEngine("pass");
    const free = { ...engine, usdPerInputToken: 0 };
    const traces = [traceFixture(), traceFixture()];
    const outcomes = await judgeTraces(
      PROJECT,
      boolean,
      traces,
      { engine: free, loadConversation },
      db,
    );
    assert.deepEqual(
      outcomes.map(({ status }) => status),
      ["scored", "scored"],
    );
    assert.equal(questions.length, 2);
    const spend = await client.query("select usd::float8 as usd from scorer_judge_spend");
    assert.deepEqual(spend.rows, [{ usd: 10 }]);
  } finally {
    await client.close();
  }
});

test("what the calls used is charged to the daily budget; a failed call keeps its hold", async () => {
  const { client, db } = await setup();
  const spent = () =>
    organizationModelSpendSince(PROJECT, new Date(NOW.getTime() - 86_400_000), db);
  try {
    const deps = { loadConversation, now: () => NOW };
    const traces = [traceFixture({ traceId: "a" }), traceFixture({ traceId: "b" })];
    await judgeTraces(PROJECT, boolean, traces, { ...deps, engine: fakeEngine("pass").engine }, db);
    const used = await spent();
    assert.ok(Math.abs(used - 2 * 1000 * 0.000001) < 1e-9, String(used));

    const broken = fakeEngine("pass");
    broken.engine.ask = async () => {
      throw new Error("down");
    };
    const outcomes = await judgeTraces(PROJECT, boolean, traces, { ...deps, ...broken }, db);
    assert.ok(outcomes.every((outcome) => outcome.status === "skipped"));
    assert.ok((await spent()) > used * 2);
  } finally {
    await client.close();
  }
});

test("a budget with room for one call judges one trace and skips the other", async () => {
  const { client, db } = await setup();
  try {
    const { engine, questions } = fakeEngine("pass");
    const oneCall = (600 + Math.ceil((boolean.prompt.length + 2 * JUDGE_TEXT_CHARS) / 2)) * 1e-6;
    engine.ask = ((ask) => async (question: JudgeQuestion) => ({
      ...(await ask(question)),
      inputTokens: 8_000,
    }))(engine.ask);
    const outcomes = await judgeTraces(
      PROJECT,
      boolean,
      [traceFixture({ traceId: "a" }), traceFixture({ traceId: "b" })],
      { engine, loadConversation, dailyBudgetUsd: oneCall * 1.1, now: () => NOW },
      db,
    );
    assert.equal(questions.length, 1);
    assert.deepEqual(outcomes.map((outcome) => outcome.status).sort(), ["scored", "skipped"]);
  } finally {
    await client.close();
  }
});

test("a sweep judges each trace once, in small batches", async () => {
  const { client, db, judgeId, checkId } = await setupSweep(25);
  try {
    const { engine, questions, projects } = fakeEngine("pass");
    const options = { judge: { engine, loadConversation } };
    await sweepScorers(options, db);
    const rows = await latestScores(PROJECT, judgeId, 100, db);
    assert.equal(rows.length, 25);
    assert.deepEqual([rows[0]?.passed, rows[0]?.confidence], [true, 0.8]);
    assert.equal((await latestScores(PROJECT, checkId, 100, db)).length, 25);
    await client.exec("update trace_scorers set cursor_at = now() - interval '1 hour'");
    await sweepScorers(options, db);
    assert.equal(questions.length, 25);
    // The sweep covers every project, so each call names its own.
    assert.deepEqual([...new Set(projects)], [PROJECT]);
  } finally {
    await client.close();
  }
});

test("without an engine, checks still score; with no budget, the skip is reported", async () => {
  const { client, db, judgeId, checkId } = await setupSweep(12);
  try {
    await sweepScorers({ judge: { engine: null, loadConversation } }, db);
    assert.equal((await latestScores(PROJECT, checkId, 100, db)).length, 12);
    assert.equal((await latestScores(PROJECT, judgeId, 100, db)).length, 0);

    await client.exec("update trace_scorers set cursor_at = now() - interval '1 hour'");
    const { engine, questions } = fakeEngine("pass");
    const result = await sweepScorers(
      { judge: { engine, loadConversation, dailyBudgetUsd: 0 } },
      db,
    );
    assert.deepEqual(result.budgetSkips, [{ projectId: PROJECT, scorerId: judgeId, traces: 12 }]);
    assert.equal(questions.length, 0);
  } finally {
    await client.close();
  }
});

test("F445-3: an engine that is down for five ticks loses no trace, and the attempts are bounded", async () => {
  const { client, db, judgeId } = await setupSweep(60);
  try {
    const { engine } = fakeEngine("pass");
    const answer = engine.ask;
    let down = true;
    let failures = 0;
    engine.ask = async (question) => {
      if (!down) return answer(question);
      failures += 1;
      throw new Error("down");
    };
    let clock = Date.now();
    const tick = async () => {
      clock += 60_000;
      const now = clock;
      await sweepScorers({ now: () => now, judge: { engine, loadConversation } }, db);
      return (await latestScores(PROJECT, judgeId, 100, db)).length;
    };
    for (let n = 0; n < 5; n++) assert.equal(await tick(), 0);
    // The wait doubles, so five ticks are three attempts of one batch.
    assert.equal(failures, 30);
    down = false;
    let scored = 0;
    for (let n = 0; n < 5 && scored < 60; n++) scored = await tick();
    assert.equal(scored, 60);
  } finally {
    await client.close();
  }
});

test("F445-3: a batch that never gets an answer is given up after its last attempt, and the next one is tried", async () => {
  const { client, db, judgeId } = await setupSweep(15);
  try {
    const { engine } = fakeEngine("pass");
    const asked: number[] = [];
    let calls = 0;
    engine.ask = async () => {
      calls += 1;
      throw new Error("down");
    };
    for (let n = 1; n <= MAX_JUDGE_ATTEMPTS + 1; n++) {
      const at = Date.now() + n * 2 * 3_600_000;
      calls = 0;
      await sweepScorers({ now: () => at, judge: { engine, loadConversation } }, db);
      asked.push(calls);
    }
    assert.deepEqual(asked, [...Array(MAX_JUDGE_ATTEMPTS).fill(10), 5]);
    assert.equal((await latestScores(PROJECT, judgeId, 100, db)).length, 0);
  } finally {
    await client.close();
  }
});

test("F445-3: traces that arrive without an engine are scored when there is one; a read that fails holds its batch too", async () => {
  const { client, db, judgeId } = await setupSweep(60);
  try {
    const sweep = (judge: JudgeDeps, hours: number) => {
      const at = Date.now() + hours * 3_600_000;
      return sweepScorers({ now: () => at, judge }, db);
    };
    const { engine } = fakeEngine("pass");
    const count = async () => (await latestScores(PROJECT, judgeId, 100, db)).length;
    await sweep({ engine: null, loadConversation }, 0);
    assert.equal(await count(), 0);
    const failed = await sweep(
      { engine, loadConversation: async () => Promise.reject(new Error("no database")) },
      0,
    );
    assert.equal(failed.failedScorers, 1);
    await sweep({ engine, loadConversation }, 2);
    assert.equal(await count(), 60);
  } finally {
    await client.close();
  }
});

test("a model that refuses every trace of a batch has answered: they are not asked again", async () => {
  const { client, db } = await setupSweep(25);
  try {
    const { engine, questions } = fakeEngine("refused");
    for (let n = 0; n < 2; n++) await sweepScorers({ judge: { engine, loadConversation } }, db);
    assert.equal(questions.length, 25);
  } finally {
    await client.close();
  }
});

test("an engine that is down is not asked for the whole backlog in one sweep", async () => {
  const { client, db } = await setupSweep(25);
  try {
    let calls = 0;
    const { engine } = fakeEngine("pass");
    engine.ask = async () => {
      calls += 1;
      throw new Error("down");
    };
    await sweepScorers({ judge: { engine, loadConversation } }, db);
    assert.equal(calls, 10);
  } finally {
    await client.close();
  }
});

/** Answers every question with `choice` ("refused": a refusal), 1,000 tokens at $1 per million. */
function fakeEngine(choice: string) {
  const questions: JudgeQuestion[] = [];
  const projects: (string | undefined)[] = [];
  const engine: JudgeEngine = {
    model: "fake",
    usdPerInputToken: 0.000001,
    async ask(question) {
      questions.push(question);
      projects.push(currentLogContext().project_id);
      const answer = choice === "refused" ? null : { choice, confidence: 0.8 };
      return { answer, inputTokens: 1000 };
    },
  };
  return { engine, questions, projects };
}

async function setup() {
  setups += 1;
  PROJECT = `11111111-1111-4111-8111-${String(setups).padStart(12, "0")}`;
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Test', 'test');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
  `);
  return { client, db: drizzle(client, { schema }) as unknown as ReturnType<typeof getDb> };
}

async function setupSweep(traces: number) {
  const { client, db } = await setup();
  const judgeId = await createScorer(PROJECT, judgeDraft(), "u1", db);
  const checkId = await createScorer(PROJECT, checkDraft(), "u1", db);
  await client.exec(`
    update trace_scorers set cursor_at = now() - interval '1 hour', created_at = now() - interval '1 hour';
  `);
  await seedTraceSummaries(
    Array.from({ length: traces }, (_, index) => ({
      projectId: PROJECT,
      traceId: `t${index + 1}`,
      startedAt: new Date(),
      durationMs: 500,
      hasError: false,
      inputTokens: 1,
      outputTokens: 1,
      costUsd: "0",
      spansMaxReceivedAt: new Date(),
      updatedAt: new Date(Date.now() - 60_000),
    })),
  );
  return { client, db, judgeId, checkId };
}
