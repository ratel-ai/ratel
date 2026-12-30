import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { getPromptVersion, listPromptVersions } from "@/lib/catalog/agent-config/queries";
import { createDrizzleCaseStore } from "@/lib/views/evals/adapters/drizzle-case-store";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { createDrizzleEvalStore } from "@/lib/views/evals/adapters/drizzle-eval-store";
import { createDrizzleExperimentStore } from "@/lib/views/evals/adapters/drizzle-experiment-store";
import { type Experiment, unscored } from "@/lib/views/evals/domain/experiment";
import type { ExperimentDeps } from "@/lib/views/evals/experiments";
import { evalExperiments } from "@/lib/views/evals/schema";
import {
  createEvalsDb,
  fakeLibrary,
  ORGANIZATION_ID,
  PROJECT_ID,
  seedEval,
} from "@/lib/views/evals/tests/support";
import type { RecordedRun } from "../evaluators/stand-in";
import { loadHarnessRunPage } from "../page-load";
import { createHarnessDeps } from "../pipeline";
import { armResultsOf, candidatesOf, getHarnessRun } from "../queries";
import { advanceHarnessRun } from "../run";
import { type HarnessEvaluationRow, harnessArmResults, harnessEvaluations } from "../schema";
import { startHarnessRun } from "../start";
import type { Proposal } from "../trainer";
import type { ArmName } from "../types";
import {
  BASE_TEXT,
  dummyTrainer,
  freeFunds,
  harnessTraces,
  methodsWith,
  seedPrompt,
  seedTurns,
  unseen,
} from "./test-support";

const REWRITE = "You are a support agent. Look up the order first.";
const DRAFT: Proposal = { kind: "prompt", text: REWRITE };
/** 32 turns in 16 sessions: the split keeps 20 of them for the test, 6 to validate and 6 to train. */
const TEST_CASES = 20;
const HARD_CASES = 6;

/** What the eval of these tests forbids. */
const REFUND = { kind: "invoke", ordinal: 1, targetId: "refund_order", outcome: "ok" } as const;
/** The answer of a trace, without the text of its model calls. */
const recordedRun = (turnId: string): RecordedRun => ({
  run: {
    turnId,
    traceId: null,
    startedAt: new Date(0).toISOString(),
    taskId: null,
    steps: [REFUND],
  },
  calls: [],
});

type Setup = {
  sandboxesOn?: boolean;
  consent?: boolean;
  limit?: number;
  turns?: number;
  /** The cost of one answer, by the text of the prompt. */
  costOf?: (text: string) => number;
};

async function setup({
  sandboxesOn = true,
  consent = true,
  limit = 5_000,
  turns = 32,
  costOf = () => 0.02,
}: Setup = {}) {
  const { db } = await createEvalsDb();
  const prompt = await seedPrompt(db);
  await seedTurns(
    db,
    Array.from({ length: turns }, (_, minute) => ({
      session: `s${Math.floor(minute / 2)}`,
      minute,
    })),
  );
  await seedEval(db, { content: { sandboxName: "support-demo", trials: 1 } });
  const version = {
    id: randomUUID(),
    projectId: PROJECT_ID,
    sandboxId: randomUUID(),
    name: "support-demo",
    git: { commit: "a".repeat(40), dirty: false },
    status: "ready" as const,
    createdAt: new Date(),
    tools: [],
    params: [],
  };
  const experiments: ExperimentDeps = {
    cases: createDrizzleCaseStore(db),
    evals: createDrizzleEvalStore(db),
    datasets: createDrizzleDatasetStore(db),
    traces: harnessTraces({ readContent: async () => consent }),
    library: fakeLibrary(),
    experiments: createDrizzleExperimentStore(db),
    sandboxes: {
      enabled: async () => sandboxesOn,
      listVersions: async () => [version],
      getVersion: async () => version,
      startRun: async () => {
        throw new Error("the trials end by hand in these tests");
      },
      getRun: async () => null,
    },
    judge: {} as ExperimentDeps["judge"],
    now: () => new Date(),
  };
  const methods = methodsWith({
    gepa: dummyTrainer("gepa", DRAFT, unseen()),
  });
  /** The sandbox runs whose agent used the prompt in its code. */
  const fallback = new Set<string>();
  const deps = createHarnessDeps({
    db,
    now: () => new Date(),
    methods,
    datasets: createDrizzleDatasetStore(db),
    experiments,
    configReads: async (runs) =>
      new Map(
        runs.map(({ id }) => [
          id,
          { pins: {}, reads: [], warning: fallback.has(id) ? "The agent used its code." : null },
        ]),
      ),
    standIn: {
      models: async () => ({ agent: null, tool: null, judge: null, standIn: false }),
      recordings: async (_projectId, ids) => new Map(ids.map((id) => [id, recordedRun(id)])),
      prices: async () => ({ overrides: {} }),
      dailyBudgetUsd: 10,
      maxSteps: 8,
    },
    limits: {
      check: async (_subject, name, { current, amount = 1 }) =>
        current + amount <= limit
          ? { ok: true }
          : { ok: false, limit: name, max: limit, current, message: `The limit is ${limit}.` },
    },
    rules: async () => [],
    runsToday: async () => 0,
    complete: async () => ({ ok: false, reason: "no_model", message: "No model.", costUsd: 0 }),
  });
  const start = async (evalName = "Refunds") => {
    const started = await startHarnessRun(
      {
        subject: { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID },
        part: "prompt",
        promptId: prompt.id,
        evalName,
        startedBy: "user_1",
      },
      { db, enabled: async () => true, funds: freeFunds, queue: async () => {} },
    );
    assert.ok(started.ok, JSON.stringify(started));
    return started.run.id;
  };
  const advance = async (runId: string) =>
    (await advanceHarnessRun(PROJECT_ID, runId, deps)).status;
  const store = experiments.experiments;
  const all = () => store.list(PROJECT_ID, 100);
  const textOf = async (experiment: Experiment) => {
    const pinned = experiment.changes.prompts?.support;
    assert.ok(pinned);
    return (await getPromptVersion(PROJECT_ID, pinned, db))?.text ?? "";
  };
  /**
   * Ends the running evals: the baseline passes 1 case, and the rewrite passes 2. Returns the text
   * of each run.
   */
  const finish = async () => {
    const texts: string[] = [];
    for (const experiment of (await all()).filter(({ state }) => state === "running")) {
      const text = await textOf(experiment);
      texts.push(text);
      const passes = 1 + Number(text.includes(REWRITE));
      const trials = await store.trials(experiment.id);
      for (const [index, trial] of trials.entries()) {
        const sandboxRunId = randomUUID();
        // The last case of each run did not read its prompt from Ratel.
        if (index === trials.length - 1) fallback.add(sandboxRunId);
        await store.finish(
          trial.id,
          unscored(index < passes ? "pass" : "fail", "scored", {
            sandboxRunId,
            output: `Answer ${index}`,
            scorers: [
              {
                scorerId: "s1",
                name: "No refund",
                kind: "check",
                gating: true,
                status: index < passes ? "pass" : "fail",
                reason: index < passes ? "It gave no refund." : "It gave a refund.",
              },
            ],
            toolCalls: [{ name: "lookup", arguments: { id: 1 }, result: "found", source: "real" }],
            costUsd: index === 0 ? costOf(text) : null,
            durationMs: 1_000 + index * 1_000,
          }),
        );
      }
      assert.ok(await store.close(experiment.id, new Date()));
    }
    return texts;
  };
  return { db, prompt, start, advance, all, finish };
}

test("a run with a Catalog prompt trains only GEPA, and stores one result for each arm on the same cases", async () => {
  const t = await setup();
  const runId = await t.start();

  assert.equal(await t.advance(runId), "training");
  assert.equal(await t.advance(runId), "training", "a second job starts nothing again");
  const run = await getHarnessRun(PROJECT_ID, runId, t.db);
  assert.equal(run?.split?.test.length, TEST_CASES);
  const [hard, ...others] = await t.all();
  assert.equal(others.length, 0, "the candidate runs on the hard cases");
  assert.equal(hard?.caseVersions.length, HARD_CASES);
  await t.finish();
  assert.equal(await t.advance(runId), "training");
  const training = (await t.all()).filter(({ state }) => state === "running");
  assert.equal(training.length, 1, "and then on the validation cases");
  for (const { caseVersions } of training) {
    assert.deepEqual(
      caseVersions.map(({ caseId }) => caseId).sort(),
      run?.split?.validation.map(({ evalCaseId }) => evalCaseId).sort(),
    );
  }
  await t.finish();

  assert.equal(await t.advance(runId), "scoring");
  const batches: HarnessEvaluationRow[] = (await t.db.select().from(harnessEvaluations)).filter(
    ({ evaluator }: HarnessEvaluationRow) => evaluator !== "recorded",
  );
  assert.deepEqual(
    batches.map(({ status, score }) => [status, score?.passed, score?.invalid]),
    [
      ["completed", 2, 1],
      ["completed", 2, 1],
    ],
  );
  assert.equal(batches[0]?.score?.cases[0]?.toolCalls, 'lookup({"id":1}) -> found');
  assert.deepEqual(run?.methods, ["gepa"]);
  // The traces of this test have no text of the model calls.
  assert.match(run?.notes[0] ?? "", /for 12 the traces do not show which prompt was live/);
  assert.equal((await candidatesOf(runId, t.db)).length, 1);
  const arms = (await t.all()).filter(({ state }) => state === "running");
  assert.equal(arms.length, 2);
  const testIds = run?.split?.test.map(({ evalCaseId }) => evalCaseId).sort();
  for (const { caseVersions } of arms) {
    assert.deepEqual(caseVersions.map(({ caseId }) => caseId).sort(), testIds);
  }
  const texts = await t.finish();
  assert.deepEqual(texts.toSorted(), [BASE_TEXT, REWRITE].toSorted());

  assert.equal(await t.advance(runId), "completed");
  const results = await armResultsOf(runId, t.db);
  const byArm = new Map(results.map((row) => [row.arm, row]));
  assert.equal(results.length, 2);
  const passed = { baseline: 1, prompt: 2 };
  for (const [arm, count] of Object.entries(passed) as Array<[ArmName, number]>) {
    const row = byArm.get(arm);
    assert.deepEqual(
      [row?.status, row?.cases, row?.passed, row?.failed, row?.invalid],
      ["completed", TEST_CASES, count, TEST_CASES - 1 - count, 1],
      arm,
    );
    assert.equal(row?.passRate, count / (TEST_CASES - 1));
    assert.equal(row?.costChange, arm === "prompt" ? 0 : null);
    assert.equal(row?.costUsd, 0.02, "only the trials that reported a cost");
    assert.equal(row?.latencyMs, 10_000, "a trial that did not read the prompt does not count");
  }
  const history = await listPromptVersions(PROJECT_ID, t.prompt.id, t.db);
  assert.deepEqual(history.map(({ text }) => text).sort(), [BASE_TEXT, REWRITE].sort());
});

test("the page reads both answers of a sandbox run from its eval runs, the changed cases first", async () => {
  const t = await setup();
  const runId = await t.start();
  let status = "";
  for (let job = 0; job < 6 && status !== "completed"; job += 1) {
    status = await t.advance(runId);
    await t.finish();
  }
  assert.equal(status, "completed");
  const model = await loadHarnessRunPage(PROJECT_ID, runId, t.db);
  assert.deepEqual(model?.proof?.counts, {
    better: 1,
    worse: 0,
    same: TEST_CASES - 2,
    unscored: 1,
  });
  const cases = model?.proof?.cases ?? [];
  assert.deepEqual(
    cases.map(({ change }) => change),
    ["better", ...Array(TEST_CASES - 2).fill("same"), "unscored"],
  );
  const [better] = cases;
  assert.match(better?.question.text ?? "", /^Where is the order of /);
  assert.deepEqual(
    [better?.before.answer.text, better?.before.verdict, better?.before.reasons],
    ["Answer 1", "Failed", ['Broke "No refund". It gave a refund.']],
  );
  assert.deepEqual(
    [better?.after.answer.text, better?.after.verdict, better?.after.reasons],
    ["Answer 1", "Passed", ['Passed "No refund". It gave no refund.']],
  );
  const skipped = cases.at(-1)?.after;
  assert.equal(skipped?.verdict, "Not scored");
  assert.match(skipped?.reasons.join() ?? "", /did not use the text of this test/);
  assert.equal(model?.training.find(({ id }) => id === "rules")?.text, "No refund");

  // The verdicts are on the run itself, so they stay when its eval runs are gone.
  await t.db.delete(evalExperiments);
  const [gone] = (await loadHarnessRunPage(PROJECT_ID, runId, t.db))?.proof?.cases ?? [];
  assert.deepEqual([gone?.change, gone?.after.verdict], ["better", "Passed"]);
  assert.match(gone?.after.answer.missing ?? "", /was deleted/);
});

test("a test that is not clear goes on with new cases only, in an eval run of its own, and warns of a higher cost", async () => {
  // The test set has 60 cases. In each look the candidate passes one case more.
  const t = await setup({ turns: 120, costOf: (text) => (text === REWRITE ? 0.03 : 0.02) });
  const runId = await t.start();
  for (let job = 0; job < 2; job += 1) {
    assert.equal(await t.advance(runId), "training");
    await t.finish();
  }
  assert.equal(await t.advance(runId), "scoring");
  const run = await getHarnessRun(PROJECT_ID, runId, t.db);
  assert.equal(run?.split?.test.length, 60);
  const seen: string[] = [];
  for (const look of [20, 40]) {
    const arms = (await t.all()).filter(({ state }) => state === "running");
    assert.equal(arms.length, 2, `the look at ${look}`);
    const [first, second] = arms.map(({ caseVersions }) =>
      caseVersions.map(({ caseId }) => caseId).sort(),
    );
    assert.equal(first?.length, 20);
    assert.deepEqual(first, second, "both arms run the same cases");
    seen.push(...(first ?? []));
    assert.equal(new Set(seen).size, look, "no case runs a second time");
    await t.finish();
    const started = (await t.all()).length;
    assert.equal(await t.advance(runId), "scoring");
    assert.equal((await t.all()).length, started + 2);
    // As when the process stops between the start of an eval run and the save of its id.
    assert.equal(await t.advance(runId), "scoring");
    assert.equal((await t.all()).length, started + 2);
    assert.deepEqual(
      (await armResultsOf(runId, t.db)).map(({ status, cases, passed }) => [status, cases, passed]),
      Array(2).fill(["pending", look + 20, null]),
    );
    const between = await loadHarnessRunPage(PROJECT_ID, runId, t.db);
    assert.deepEqual(
      [between?.gain, between?.proof, between?.arms?.map(({ state }) => state)],
      [null, null, ["running", "running"]],
      "a test that goes on is no result",
    );
    assert.equal(between?.state.open, true);
    assert.match(between?.now?.text ?? "", /at most 60\. After 20 and 40 cases the test stops/);
  }
  await t.finish();
  assert.equal(await t.advance(runId), "completed");
  const [prompt, baseline] = await armResultsOf(runId, t.db);
  assert.deepEqual(
    [baseline, prompt].map((row) => [row?.arm, row?.cases, row?.passed, row?.invalid]),
    [
      ["baseline", 60, 3, 3],
      ["prompt", 60, 6, 3],
    ],
  );
  assert.equal(baseline?.costChange, null);
  assert.equal(prompt?.costChange?.toFixed(2), "0.50");
  const ended = await getHarnessRun(PROJECT_ID, runId, t.db);
  assert.equal(ended?.outcomeCode, null, "a higher cost refuses nothing");
  assert.match(ended?.notes.at(-1) ?? "", /costs about 50% more/);

  const page = await loadHarnessRunPage(PROJECT_ID, runId, t.db);
  assert.deepEqual(page?.gain?.cost, {
    text: "Each answer costs about 50% more.",
    isMuchMore: true,
  });
  assert.doesNotMatch(page?.notes.join() ?? "", /costs about/, "the result says it one time");
  assert.equal(page?.proof?.cases.length, 60);
  for (const { before, after } of page?.proof?.cases ?? []) {
    assert.match(
      before.answer.text ?? "",
      /^Answer \d+$/,
      "the answers of all three looks are there",
    );
    assert.match(after.answer.text ?? "", /^Answer \d+$/);
  }
  assert.deepEqual(
    page?.arms?.map(({ evalRunHrefs }) => evalRunHrefs.length),
    [3, 3],
  );
});

test("a start that repeats pays one time", async () => {
  const t = await setup();
  const runId = await t.start();
  await t.advance(runId);
  await t.finish();
  await t.advance(runId);
  await t.finish();
  assert.equal(await t.advance(runId), "scoring");
  const started = (await t.all()).length;
  // As when the process stops between the start of an eval run and the save of its id.
  await t.db.update(harnessArmResults).set({ ref: null });
  assert.equal(await t.advance(runId), "scoring");
  assert.equal((await t.all()).length, started, "the eval runs are found, not started again");
  await t.finish();
  assert.equal(await t.advance(runId), "completed");
});

test("a run whose arms do not fit the daily limit starts no sandbox run", async () => {
  const t = await setup({ limit: 2 * TEST_CASES - 1 });
  const runId = await t.start();
  assert.equal(await t.advance(runId), "refused");
  const run = await getHarnessRun(PROJECT_ID, runId, t.db);
  assert.equal(run?.outcomeCode, "limit_reached");
  assert.match(run?.outcomeMessage ?? "", /need 40 sandbox runs/);
  assert.deepEqual(await t.all(), []);
});

test("the training leaves the runs of the arms: without room for more, the run says why", async () => {
  const t = await setup({ limit: 2 * TEST_CASES });
  const runId = await t.start();
  assert.equal(await t.advance(runId), "completed");
  const run = await getHarnessRun(PROJECT_ID, runId, t.db);
  assert.equal(run?.outcomeCode, "no_candidate");
  assert.match(run?.outcomeMessage ?? "", /made no candidate.*46 sandbox runs/);
  assert.deepEqual(await t.all(), []);
});

test("a project that cannot run its agent on the cases is refused with the reason", async () => {
  const cases: Array<[Setup, string, string]> = [
    [{ sandboxesOn: false }, "Refunds", "no_model"],
    [{ consent: false }, "Refunds", "no_content_access"],
    [{}, "Other", "no_eval"],
  ];
  for (const [over, evalName, code] of cases) {
    const t = await setup(over);
    const runId = await t.start(evalName);
    assert.equal(await t.advance(runId), "refused");
    assert.equal((await getHarnessRun(PROJECT_ID, runId, t.db))?.outcomeCode, code);
    assert.deepEqual(await t.all(), []);
  }
});
