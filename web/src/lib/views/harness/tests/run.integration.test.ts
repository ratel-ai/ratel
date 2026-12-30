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
import { advanceHarnessRun, type HarnessDeps } from "../run";
import { harnessRuns } from "../schema";
import { startHarnessRun } from "../start";
import { MAX_ERRORS, MAX_MODEL_FAILURES } from "../train";
import type { HarnessTrainer, Proposal, TrainerEvaluation } from "../trainer";
import type { HarnessCase, HarnessMethodId, VariantScore } from "../types";
import { variantScoreOf } from "../variant-score";
import {
  BASE_TEXT,
  dummyTrainer,
  freeFunds,
  methodsWith,
  seedPrompt,
  unseen,
} from "./test-support";

const SUBJECT = { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID };
const REWRITE_TEXT = `${BASE_TEXT} Look up the order first.`;
const REWRITE: Proposal = { kind: "prompt", text: REWRITE_TEXT };
const LESSONS: Proposal = {
  kind: "playbook",
  playbook: { items: [{ id: "a", text: "Look up the order.", helpful: 1, harmful: 0 }] },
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

const scoreOf = (cases: readonly HarnessCase[], isPass: boolean): VariantScore =>
  variantScoreOf(
    cases.map(({ id }) => ({
      caseId: id,
      result: isPass ? "pass" : "fail",
      reasons: [],
      output: null,
      toolCalls: null,
    })),
    [],
  );

/** The training part of the pipeline on a database: the cases and the scores are given. */
async function setup(method: HarnessMethodId, trainer: HarnessTrainer) {
  const { db } = await createEvalsDb();
  const prompt = await seedPrompt(db);
  const cases = {
    train: [harnessCase("train")],
    validation: [harnessCase("validation")],
    test: [harnessCase("test")],
    saved: [],
  };
  const answers: TrainerEvaluation[] = [];
  const scoredKinds: string[] = [];
  const deps: HarnessDeps = {
    db,
    now: () => new Date(),
    methods: methodsWith({ [method]: trainer }),
    prepare: async () => ({ ok: true, change: { evaluator: "sandbox" } }),
    loadCases: async () => cases,
    scoreRecorded: async (_run, some) => ({ status: "scored", score: scoreOf(some, false) }),
    evaluate: async (_run, some) =>
      answers.shift() ?? { status: "scored", score: scoreOf(some, true) },
    complete: async () => ({ ok: false, reason: "no_model", message: "No model.", costUsd: 0 }),
    scoreVersions: async () => ({ ok: true, done: true }),
    scoreArms: async (_run, { kind }) => {
      scoredKinds.push(kind);
      return { ok: true, done: true };
    },
  };
  const start = (enabled = true) =>
    startHarnessRun(
      {
        subject: SUBJECT,
        part: trainer.kind,
        promptId: prompt.id,
        startedBy: "user_1",
      },
      { db, enabled: async () => enabled, funds: freeFunds, queue: async () => {} },
    );
  const begun = async () => {
    const started = await start();
    assert.ok(started.ok, JSON.stringify(started));
    return started.run;
  };
  return { db, deps, prompt, start, begun, answers, scoredKinds };
}

test("a run trains one method, waits for a score, and keeps its candidate", async () => {
  const saw = unseen();
  const t = await setup("gepa", dummyTrainer("gepa", REWRITE, saw));
  const run = await t.begun();
  t.answers.push({ status: "pending" });
  assert.deepEqual(await advanceHarnessRun(PROJECT_ID, run.id, t.deps), { status: "training" });
  assert.deepEqual(await advanceHarnessRun(PROJECT_ID, run.id, t.deps), { status: "completed" });

  assert.equal(saw.setups, 1, "the second job goes on from the saved state");
  assert.deepEqual([saw.train, saw.hard], [["train"], ["train"]], "only the training cases");
  const [candidate, ...others] = await candidatesOf(run.id, t.db);
  assert.equal(others.length, 0);
  assert.ok(candidate?.promptVersionId);
  const version = await getPromptVersion(PROJECT_ID, candidate.promptVersionId, t.db);
  assert.equal(version?.source, "proposal");
  assert.equal(version?.version, null, "it is not served");
  assert.equal(version?.text, REWRITE_TEXT);
  assert.deepEqual(t.scoredKinds, ["prompt"]);
});

test("a method that breaks fails the run after a few jobs, and nothing is scored", async () => {
  const broken: HarnessTrainer = {
    method: "ace",
    kind: "playbook",
    setup: () => null,
    // The wrong kind of candidate.
    propose: async (state) => ({ next: "candidate", state, proposal: REWRITE }),
  };
  const t = await setup("ace", broken);
  const run = await t.begun();
  for (let job = 0; job < MAX_ERRORS; job += 1) await advanceHarnessRun(PROJECT_ID, run.id, t.deps);
  const ended = await getHarnessRun(PROJECT_ID, run.id, t.db);
  assert.deepEqual([ended?.status, ended?.outcomeCode], ["failed", "training_failed"]);
  assert.equal(ended?.progress.ace?.phase, "failed");
  assert.deepEqual(t.scoredKinds, []);
});

test("a playbook wins as a prompt does, and a refused scoring ends with its reason", async () => {
  const t = await setup("ace", dummyTrainer("ace", LESSONS, unseen()));
  await advanceHarnessRun(PROJECT_ID, (await t.begun()).id, t.deps);
  assert.deepEqual(t.scoredKinds, ["playbook"]);

  const none = await setup("ace", dummyTrainer("ace", LESSONS, unseen()));
  const run = await none.begun();
  none.answers.push({ status: "refused", message: "The daily limit is used." });
  await advanceHarnessRun(PROJECT_ID, run.id, none.deps);
  const ended = await getHarnessRun(PROJECT_ID, run.id, none.db);
  assert.equal(ended?.outcomeCode, "no_candidate");
  assert.match(ended?.outcomeMessage ?? "", /made no candidate\. The daily limit is used/);
});

test("a draft that changes nothing is no candidate, and starts no arm", async () => {
  const same: Proposal = { kind: "prompt", text: BASE_TEXT };
  const t = await setup("gepa", dummyTrainer("gepa", same, unseen()));
  const run = await t.begun();
  await advanceHarnessRun(PROJECT_ID, run.id, t.deps);
  const ended = await getHarnessRun(PROJECT_ID, run.id, t.db);
  assert.equal(ended?.outcomeCode, "no_candidate");
  assert.deepEqual(t.scoredKinds, []);
});

const setupGepa = () => setup("gepa", gepa.trainer());

test("GEPA stores its best prompt as one proposal, with the model inside its caps", async () => {
  const t = await setupGepa();
  t.deps.complete = (run, feature, request) =>
    completeWithinBudget(run, feature, request, {
      db: t.db,
      now: () => new Date(),
      model: () =>
        fakeTextModel({
          model: "claude-sonnet-5-5",
          reply: () =>
            JSON.stringify({ edits: [{ find: "", replace: "Look up the order first." }] }),
        }),
      dailyBudgetUsd: 10,
    });
  const run = await t.begun();
  assert.deepEqual(await advanceHarnessRun(PROJECT_ID, run.id, t.deps), { status: "completed" });
  const [candidate, ...others] = await candidatesOf(run.id, t.db);
  assert.equal(others.length, 0);
  assert.ok(candidate?.promptVersionId);
  const version = await getPromptVersion(PROJECT_ID, candidate.promptVersionId, t.db);
  assert.deepEqual(
    [version?.source, version?.text],
    ["proposal", `${BASE_TEXT}\nLook up the order first.`],
  );
});

test("GEPA with no candidate ends the run with its reason", async () => {
  const t = await setupGepa();
  const run = await t.begun();
  await advanceHarnessRun(PROJECT_ID, run.id, t.deps);
  const ended = await getHarnessRun(PROJECT_ID, run.id, t.db);
  assert.equal(ended?.outcomeCode, "no_candidate");
  assert.match(ended?.outcomeMessage ?? "", /No model\./);
});

test("model calls that fail wait for a later job, and a few in a row end the training", async () => {
  const t = await setupGepa();
  let calls = 0;
  t.deps.complete = async () => {
    calls += 1;
    throw new Error("503");
  };
  const run = await t.begun();
  const statuses: string[] = [];
  for (let job = 0; job < MAX_MODEL_FAILURES + 1; job += 1) {
    statuses.push((await advanceHarnessRun(PROJECT_ID, run.id, t.deps)).status);
  }
  assert.deepEqual(statuses, ["training", "training", "training", "completed"]);
  assert.equal(calls, MAX_MODEL_FAILURES);
  const ended = await getHarnessRun(PROJECT_ID, run.id, t.db);
  assert.match(ended?.outcomeMessage ?? "", /The model calls failed/);
});

test("a prompt with no text ends GEPA with a reason", async () => {
  const t = await setupGepa();
  const run = await t.begun();
  await t.db.update(harnessRuns).set({ baseText: "" }).where(eq(harnessRuns.id, run.id));
  await advanceHarnessRun(PROJECT_ID, run.id, t.deps);
  const ended = await getHarnessRun(PROJECT_ID, run.id, t.db);
  assert.equal(ended?.status, "completed");
  assert.match(ended?.outcomeMessage ?? "", /no stored text/);
});

test("a start is refused with the switch off and beside an open run", async () => {
  const t = await setup("gepa", dummyTrainer("gepa", REWRITE, unseen()));
  const code = async (result: ReturnType<typeof t.start>) => {
    const answer = await result;
    return answer.ok ? "ok" : answer.code;
  };
  assert.equal(await code(t.start(false)), "off");
  assert.equal(await code(t.start()), "ok");
  assert.equal(await code(t.start()), "already_running");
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
      listToLookAt: async () => [PROJECT_ID],
      lookAt: async (projectId) => {
        calls.push(`look ${projectId}`);
        return { seen: 0, gone: 0, compared: 0 };
      },
      listOn: async () => [PROJECT_ID],
      scoreLive: async (projectId) => {
        calls.push(`score ${projectId}`);
        return { chosen: 1, scores: 3 };
      },
      watch: async (projectId) => {
        calls.push(`watch ${projectId}`);
        return null;
      },
      listUnreported: async () => [],
      report: async () => {},
      markReported: async () => {},
    });
    const job = registration.jobs?.[ADVANCE_HARNESS_RUN_JOB];
    assert.ok(job);
    const result = await job({
      id: "job-1",
      projectId: PROJECT_ID,
      kind: ADVANCE_HARNESS_RUN_JOB,
      payload: { runId: "run-1" },
    });
    for (const step of registration.drainSteps ?? []) await step.run();
    assert.deepEqual(result, { status: on ? "training" : "off" });
    assert.deepEqual(
      calls,
      on
        ? [
            "advance run-1",
            "queue run-1",
            `score ${PROJECT_ID}`,
            `look ${PROJECT_ID}`,
            `watch ${PROJECT_ID}`,
          ]
        : [],
    );
  }
});

test("a model call stays inside the cap of its feature and the daily budget, and the run keeps its cost", async () => {
  const t = await setup("gepa", dummyTrainer("gepa", REWRITE, unseen()));
  const run = await t.begun();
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
