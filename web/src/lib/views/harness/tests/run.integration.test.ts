import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { getPromptVersion } from "@/lib/catalog/agent-config/queries";
import { fakeTextModel } from "@/lib/readings/models/fake";
import { createEvalsDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { gepa } from "../methods/gepa";
import { completeWithinBudget } from "../model";
import { candidatesOf, getHarnessRun, harnessSpendSince } from "../queries";
import { ADVANCE_HARNESS_RUN_JOB } from "../queue";
import { createHarnessRegistration } from "../register";
import { advanceHarnessRun, type HarnessDeps, MAX_ERRORS } from "../run";
import { harnessRuns } from "../schema";
import { startHarnessRun } from "../start";
import type { CandidateDraft, HarnessTrainer, TrainerEvaluation } from "../trainer";
import type { HarnessCase } from "../types";
import { BASE_TEXT, dummyTrainer, methodsWith, seedPrompt } from "./test-support";

const SUBJECT = { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID };
const REWRITE: CandidateDraft = {
  kind: "prompt",
  text: `${BASE_TEXT} Look up the order first.`,
  summary: "Looks up the order.",
};
const LESSONS: CandidateDraft = {
  kind: "playbook",
  playbook: { items: [{ id: "a", text: "Look up the order.", helpful: 1, harmful: 0 }] },
  summary: "One lesson.",
};

function harnessCase(id: string): HarnessCase {
  return {
    id,
    sessionId: `session-${id}`,
    endedAt: new Date(0),
    failed: false,
    evalCaseId: null,
    content: null,
    recordedOutput: null,
  };
}

/** The training part of the pipeline on a database: the cases and the scores are given. */
async function setup(trainers: Parameters<typeof methodsWith>[0]) {
  const { db } = await createEvalsDb();
  const prompt = await seedPrompt(db);
  const cases = {
    train: [harnessCase("train")],
    validation: [harnessCase("validation")],
    test: [harnessCase("test")],
  };
  const scored: TrainerEvaluation = {
    status: "scored",
    score: {
      passed: 1,
      failed: 0,
      invalid: 0,
      passRate: 1,
      costUsd: null,
      latencyMs: null,
      cases: [],
    },
  };
  const answers: TrainerEvaluation[] = [];
  const armsOf: string[][] = [];
  const deps: HarnessDeps = {
    db,
    now: () => new Date(),
    methods: methodsWith(trainers),
    prepare: async () => ({ ok: true, change: { evaluator: "sandbox" } }),
    loadCases: async () => cases,
    evaluate: async () => answers.shift() ?? scored,
    complete: async () => ({ ok: false, reason: "no_model", message: "No model.", costUsd: 0 }),
    scoreArms: async (_run, candidates) => {
      armsOf.push(candidates.map(({ kind }) => kind));
      return { ok: true, done: true };
    },
  };
  const start = (methods: Array<"gepa" | "ace">, enabled = true) =>
    startHarnessRun(
      { subject: SUBJECT, promptId: prompt.id, methods, startedBy: "user_1" },
      { db, enabled: async () => enabled, methods: deps.methods, queue: async () => {} },
    );
  const begun = async (methods: Array<"gepa" | "ace">) => {
    const started = await start(methods);
    assert.ok(started.ok, JSON.stringify(started));
    return started.run;
  };
  return { db, deps, prompt, start, begun, answers, armsOf };
}

const watch = () =>
  ({ train: [], validation: [], setups: 0 }) as Parameters<typeof dummyTrainer>[2];

test("a run trains two methods, waits for a score, and keeps one candidate for each", async () => {
  const [gepaSaw, aceSaw] = [watch(), watch()];
  const t = await setup({
    gepa: dummyTrainer("gepa", REWRITE, gepaSaw),
    ace: dummyTrainer("ace", LESSONS, aceSaw),
  });
  const run = await t.begun(["gepa", "ace"]);
  t.answers.push({ status: "pending" });
  assert.deepEqual(await advanceHarnessRun(PROJECT_ID, run.id, t.deps), { status: "training" });
  assert.deepEqual(await advanceHarnessRun(PROJECT_ID, run.id, t.deps), { status: "completed" });

  assert.equal(gepaSaw.setups, 1, "the second job goes on from the saved state");
  assert.deepEqual(
    [...gepaSaw.train, ...gepaSaw.validation].map(({ id }) => id),
    ["train", "validation"],
    "a method does not see the test cases",
  );
  const candidates = await candidatesOf(run.id, t.db);
  const prompt = candidates.find(({ method }) => method === "gepa");
  const playbook = candidates.find(({ method }) => method === "ace");
  assert.ok(prompt?.promptVersionId);
  const version = await getPromptVersion(PROJECT_ID, prompt.promptVersionId, t.db);
  assert.equal(version?.source, "proposal");
  assert.equal(version?.version, null, "it is not served");
  assert.equal(version?.text, REWRITE.kind === "prompt" ? REWRITE.text : "");
  assert.deepEqual(playbook?.playbook, LESSONS.kind === "playbook" ? LESSONS.playbook : null);
  assert.deepEqual(
    t.armsOf.map((kinds) => kinds.toSorted()),
    [["playbook", "prompt"]],
  );
});

test("a method that asks for the test cases, or that keeps failing, ends alone", async () => {
  const cheat: HarnessTrainer = {
    method: "ace",
    kind: "playbook",
    setup: async () => null,
    step: async (_state, context) => {
      await context.evaluate([harnessCase("test")], { prompt: null, playbook: null });
      return { state: null, next: "finalize" };
    },
    finalize: async () => LESSONS,
  };
  const t = await setup({ gepa: dummyTrainer("gepa", REWRITE, watch()), ace: cheat });
  const run = await t.begun(["gepa", "ace"]);
  for (let job = 0; job < MAX_ERRORS; job += 1) await advanceHarnessRun(PROJECT_ID, run.id, t.deps);
  const ended = await getHarnessRun(PROJECT_ID, run.id, t.db);
  assert.equal(ended?.status, "completed");
  assert.equal(ended?.progress.ace?.phase, "failed");
  assert.equal(ended?.progress.gepa?.phase, "done");
  assert.deepEqual(t.armsOf, [["prompt"]]);
});

test("a draft that changes nothing is no candidate, and starts no arm", async () => {
  const same: CandidateDraft = { kind: "prompt", text: BASE_TEXT, summary: "" };
  const t = await setup({ gepa: dummyTrainer("gepa", same, watch()) });
  const run = await t.begun(["gepa"]);
  await advanceHarnessRun(PROJECT_ID, run.id, t.deps);
  const ended = await getHarnessRun(PROJECT_ID, run.id, t.db);
  assert.equal(ended?.outcomeCode, "no_candidate");
  assert.deepEqual(t.armsOf, []);
});

/** GEPA on a database: a rewrite passes every case, and the live prompt passes none. */
async function setupGepa() {
  const trainer = gepa.trainer?.();
  assert.ok(trainer);
  const t = await setup({ gepa: trainer, ace: dummyTrainer("ace", LESSONS, watch()) });
  t.deps.evaluate = async (_run, cases, { prompt }) => {
    const passes = prompt !== null;
    const count = cases.length;
    return {
      status: "scored",
      score: {
        passed: passes ? count : 0,
        failed: passes ? 0 : count,
        invalid: 0,
        passRate: passes ? 1 : 0,
        costUsd: null,
        latencyMs: null,
        cases: cases.map(({ id }) => ({
          caseId: id,
          result: passes ? ("pass" as const) : ("fail" as const),
          reasons: [],
          output: null,
          toolCalls: null,
        })),
      },
    };
  };
  return t;
}

test("GEPA stores its best prompt as one proposal, with the model inside its caps", async () => {
  const t = await setupGepa();
  t.deps.complete = (run, feature, request) =>
    completeWithinBudget(run, feature, request, {
      db: t.db,
      now: () => new Date(),
      model: () =>
        fakeTextModel({
          model: "claude-sonnet-5-5",
          reply: () => JSON.stringify({ prompt: "Look up the order first." }),
        }),
      dailyBudgetUsd: 10,
    });
  const run = await t.begun(["gepa"]);
  assert.deepEqual(await advanceHarnessRun(PROJECT_ID, run.id, t.deps), { status: "completed" });
  const [candidate, ...others] = await candidatesOf(run.id, t.db);
  assert.equal(others.length, 0);
  assert.ok(candidate?.promptVersionId);
  const version = await getPromptVersion(PROJECT_ID, candidate.promptVersionId, t.db);
  assert.deepEqual([version?.source, version?.text], ["proposal", "Look up the order first."]);
});

test("GEPA with no candidate ends the run with its reason", async () => {
  const t = await setupGepa();
  const run = await t.begun(["gepa"]);
  await advanceHarnessRun(PROJECT_ID, run.id, t.deps);
  const ended = await getHarnessRun(PROJECT_ID, run.id, t.db);
  assert.equal(ended?.outcomeCode, "no_candidate");
  assert.match(ended?.outcomeMessage ?? "", /gepa: No model\./);
});

test("a prompt with no text ends GEPA with a reason, and ACE still runs", async () => {
  const t = await setupGepa();
  const run = await t.begun(["gepa", "ace"]);
  await t.db.update(harnessRuns).set({ baseText: "" }).where(eq(harnessRuns.id, run.id));
  await advanceHarnessRun(PROJECT_ID, run.id, t.deps);
  const ended = await getHarnessRun(PROJECT_ID, run.id, t.db);
  assert.equal(ended?.status, "completed");
  assert.match(ended?.progress.gepa?.message ?? "", /no stored text/);
  assert.deepEqual(t.armsOf, [["playbook"]]);
});

test("a start is refused with the switch off, for a method that is not built, and beside an open run", async () => {
  const t = await setup({ gepa: dummyTrainer("gepa", REWRITE, watch()) });
  const code = async (result: ReturnType<typeof t.start>) => {
    const answer = await result;
    return answer.ok ? "ok" : answer.code;
  };
  assert.equal(await code(t.start(["gepa"], false)), "off");
  assert.equal(await code(t.start(["ace"])), "no_method");
  assert.equal(await code(t.start(["gepa"])), "ok");
  assert.equal(await code(t.start(["gepa"])), "already_running");
});

test("with the switch off, the job and the drain step do nothing", async () => {
  for (const on of [false, true]) {
    const calls: string[] = [];
    const registration = createHarnessRegistration({
      offForAll: () => false,
      enabled: async () => on,
      listOpen: async () => [{ id: "run-1", projectId: PROJECT_ID }],
      queue: async (_projectId, runId) => {
        calls.push(`queue ${runId}`);
        return { queued: true };
      },
      advance: async (_projectId, runId) => {
        calls.push(`advance ${runId}`);
        return { status: "training" };
      },
    });
    const job = registration.jobs?.[ADVANCE_HARNESS_RUN_JOB];
    assert.ok(job);
    const result = await job({
      id: "job-1",
      projectId: PROJECT_ID,
      kind: ADVANCE_HARNESS_RUN_JOB,
      payload: { runId: "run-1" },
    });
    await registration.drainSteps?.[0]?.run();
    assert.deepEqual(result, { status: on ? "training" : "off" });
    assert.deepEqual(calls, on ? ["advance run-1", "queue run-1"] : []);
  }
});

test("a model call stays inside the cap of its feature and the daily budget, and the run keeps its cost", async () => {
  const t = await setup({ gepa: dummyTrainer("gepa", REWRITE, watch()) });
  const run = await t.begun(["gepa"]);
  const request = { system: "s", user: "u", maxTokens: 1_000 };
  const call = (over: { maxTokens?: number; dailyBudgetUsd?: number; none?: boolean } = {}) =>
    completeWithinBudget(
      run,
      "harness_gepa_reflect",
      { ...request, maxTokens: over.maxTokens ?? 1_000 },
      {
        db: t.db,
        now: () => new Date(),
        model: () =>
          over.none
            ? null
            : fakeTextModel({ model: "claude-sonnet-5-5", reply: () => '{"prompt":"x"}' }),
        dailyBudgetUsd: over.dailyBudgetUsd ?? 10,
      },
    );
  const reason = async (answer: ReturnType<typeof call>) => {
    const reply = await answer;
    return reply.ok ? "ok" : reply.reason;
  };
  assert.equal(await reason(call({ none: true })), "no_model");
  assert.equal(await reason(call({ maxTokens: 1_000_000 })), "over_cap");
  assert.equal(await reason(call({ dailyBudgetUsd: 0.000001 })), "budget");
  const since = new Date(Date.now() - 60_000);
  assert.equal(await harnessSpendSince(PROJECT_ID, since, t.db), 0, "a refused call costs nothing");
  const paid = await call();
  assert.ok(paid.ok && paid.costUsd > 0 && paid.costUsd < 0.25);
  const spent = await harnessSpendSince(PROJECT_ID, since, t.db);
  assert.ok(Math.abs(spent - paid.costUsd) < 1e-6, "the method gets the cost that the run keeps");
});
