import assert from "node:assert/strict";
import { test } from "node:test";
import type { CloudEvent } from "@/lib/ingest/cloud-schema";
import type { ModelCall } from "@/lib/views/eval-gate/calls";
import type { EvalScorer } from "@/lib/views/evals/domain/eval";
import type { JudgeDeps } from "@/lib/views/evals/judge";
import { createEvalsDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/evals/tests/support";
import type { RecordedRun } from "../evaluators/stand-in";
import { getHarnessRun, insertHarnessRun } from "../queries";
import { type RecordedDeps, scoreRecordedAnswers } from "../recorded-answers";
import type { HarnessCase } from "../types";

/** The recorded answers get a score from the judge. No dependency here can run an agent. */

const KIND: EvalScorer = {
  id: "kind",
  name: "Is kind",
  gating: true,
  definition: { kind: "judge", config: { prompt: "Is the answer kind?" } } as never,
};
const USD_PER_TOKEN = 0.00001;

function harnessCase(id: string, recordedOutput: string | null): HarnessCase {
  return {
    id,
    sessionId: id,
    endedAt: new Date(0),
    failed: false,
    evalCaseId: id,
    content: { input: "Where is it?", earlierTurns: [], toolFixtures: [], expectedOutput: null },
    recordedOutput,
  };
}

function recordedRun(turnId: string): RecordedRun {
  const at = new Date(0);
  const payload: CloudEvent = {
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    ts: at.toISOString(),
    messages: [
      { role: "user", content: "Where is it?" },
      {
        role: "assistant",
        content: [{ type: "tool_call", id: "c1", name: "lookup", arguments: { order: "A1" } }],
      },
      { role: "tool", tool_call_id: "c1", content: '{"day":"Mon"}' },
      { role: "assistant", content: "An answer." },
    ],
  };
  const first = { ...payload, messages: payload.messages.slice(0, 2) };
  const call = (event: CloudEvent): ModelCall => ({
    turnId,
    occurredAt: at,
    model: null,
    finishReason: null,
    costUsd: 0.25,
    latencyMs: 1,
    inputTokens: 1,
    outputTokens: 1,
    payload: event,
  });
  return {
    run: { turnId, traceId: null, startedAt: at.toISOString(), taskId: null, steps: [] },
    calls: [call(first), call(payload)],
  };
}

async function setup(dailyBudgetUsd = 10) {
  const { db } = await createEvalsDb();
  const run = await insertHarnessRun(
    {
      projectId: PROJECT_ID,
      organizationId: ORGANIZATION_ID,
      methods: ["ace"],
      seed: "seed",
      baseText: "",
      startedBy: "user_1",
    },
    db,
  );
  const asked: string[] = [];
  const judge = {
    judge: {
      judgeFor: async () => ({
        provider: "typesafe",
        model: "judge",
        payer: "ratel",
        usdPerInputToken: USD_PER_TOKEN,
        ask: async ({ input, options }: { input: string; options: Array<{ id: string }> }) => {
          asked.push(input);
          const isAnswer = options.some(({ id }) => id === "yes");
          const choice = isAnswer ? (input.includes("Go away") ? "no" : "yes") : options[0]?.id;
          return { answer: { choice, confidence: 0.9 }, inputTokens: 100 };
        },
      }),
    },
    limits: { dailyBudgetUsd: async () => null },
    budget: {},
    recordModelCall: () => {},
    now: () => new Date(),
  } as unknown as JudgeDeps;
  const knobs = { dailyBudgetUsd };
  const score = (cases: readonly HarnessCase[], over: Partial<RecordedDeps> = {}) =>
    scoreRecordedAnswers(run, cases, [KIND], {
      db,
      now: () => new Date(),
      dailyBudgetUsd: knobs.dailyBudgetUsd,
      recordings: async (_projectId, ids) => new Map(ids.map((id) => [id, recordedRun(id)])),
      judge,
      ...over,
    });
  const spent = async () => (await getHarnessRun(PROJECT_ID, run.id, db))?.spendUsd ?? 0;
  return { score, asked, spent, knobs };
}

test("recorded answers get the scores and the evidence of new ones, with no agent run", async () => {
  const t = await setup();
  const result = await t.score([harnessCase("a", "On Monday."), harnessCase("b", "Go away.")]);
  assert.ok(result.status === "scored");
  assert.deepEqual([result.score.passed, result.score.failed], [1, 1]);
  const [good, bad] = result.score.cases;
  assert.deepEqual([good?.caseId, good?.result, good?.output], ["a", "pass", "On Monday."]);
  assert.match(bad?.reasons[0] ?? "", /broke the rule "Is kind".*Is the answer kind\?/);
  assert.equal(bad?.toolCalls, 'lookup({"order":"A1"}) -> {"day":"Mon"}');
  // Two questions for each case.
  assert.equal(t.asked.length, 4);
  assert.ok(Math.abs((await t.spent()) - 4 * 100 * USD_PER_TOKEN) < 1e-9, "the run paid the judge");
});

test("a case with no recorded answer, or with no stored run, is invalid and asks no judge", async () => {
  const t = await setup();
  const empty = await t.score([harnessCase("a", null), harnessCase("b", "  ")]);
  assert.ok(empty.status === "scored");
  const { failed, invalid, passRate } = empty.score;
  assert.deepEqual([failed, invalid, passRate], [0, 2, null]);
  assert.match(empty.score.cases[0]?.reasons[0] ?? "", /no recorded answer/);
  const gone = await t.score([harnessCase("c", "Yes.")], { recordings: async () => new Map() });
  assert.ok(gone.status === "scored" && gone.score.invalid === 1);
  assert.equal(t.asked.length, 0);
});

test("a case is judged one time in a run, also when a later request has other cases beside it", async () => {
  const t = await setup();
  const [a, b, c] = ["a", "b", "c"].map((id) => harnessCase(id, "Go away."));
  assert.ok(a && b && c);
  const first = await t.score([a, b]);
  const calls = t.asked.length;
  assert.deepEqual(await t.score([a, b]), first);
  assert.equal(t.asked.length, calls);
  const more = await t.score([b, c]);
  assert.ok(more.status === "scored" && more.score.failed === 2);
  assert.equal(t.asked.length, calls + 2, "only the new case");
});

test("with the daily model budget used, the scoring waits and goes on later", async () => {
  const t = await setup(0.01);
  const cases = [harnessCase("a", "On Monday.")];
  assert.deepEqual(await t.score(cases), { status: "pending" });
  assert.equal(t.asked.length, 0);
  t.knobs.dailyBudgetUsd = 10;
  assert.equal((await t.score(cases)).status, "scored");
});
