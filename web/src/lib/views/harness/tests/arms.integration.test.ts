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
import {
  createEvalsDb,
  fakeLibrary,
  ORGANIZATION_ID,
  PROJECT_ID,
  seedEval,
} from "@/lib/views/evals/tests/support";
import { createHarnessDeps } from "../pipeline";
import { armResultsOf, candidatesOf, getHarnessRun } from "../queries";
import { advanceHarnessRun } from "../run";
import { type HarnessEvaluationRow, harnessArmResults, harnessEvaluations } from "../schema";
import { startHarnessRun } from "../start";
import type { CandidateDraft } from "../trainer";
import type { ArmName } from "../types";
import {
  BASE_TEXT,
  dummyTrainer,
  harnessTraces,
  methodsWith,
  seedPrompt,
  seedTurns,
} from "./test-support";

const REWRITE = "You are a support agent. Look up the order first.";
const LESSON = "Say the date of the delivery.";
const DRAFTS = {
  gepa: { kind: "prompt", text: REWRITE, summary: "" },
  ace: {
    kind: "playbook",
    playbook: { items: [{ id: "a", text: LESSON, helpful: 1, harmful: 0 }] },
    summary: "",
  },
} satisfies Record<string, CandidateDraft>;
/** 20 turns in 10 sessions: the split keeps 6 of them for the test. */
const TEST_CASES = 6;

type Setup = { sandboxesOn?: boolean; consent?: boolean; limit?: number };

async function setup({ sandboxesOn = true, consent = true, limit = 5_000 }: Setup = {}) {
  const { db } = await createEvalsDb();
  const prompt = await seedPrompt(db);
  await seedTurns(
    db,
    Array.from({ length: 20 }, (_, minute) => ({ session: `s${Math.floor(minute / 2)}`, minute })),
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
  const watch = () => ({ train: [], validation: [], setups: 0 });
  const methods = methodsWith({
    gepa: dummyTrainer("gepa", DRAFTS.gepa, watch()),
    ace: dummyTrainer("ace", DRAFTS.ace, watch()),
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
      recordings: async () => new Map(),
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
    runsToday: async () => 0,
    complete: async () => ({ ok: false, reason: "no_model", message: "No model.", costUsd: 0 }),
  });
  const start = async (ids: Array<"gepa" | "ace">, evalName = "Refunds") => {
    const started = await startHarnessRun(
      {
        subject: { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID },
        promptId: prompt.id,
        methods: ids,
        evalName,
        startedBy: "user_1",
      },
      { db, enabled: async () => true, methods, queue: async () => {} },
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
   * Ends the running evals as an agent that needs each lesson for one more case: the baseline
   * passes 1 case, and the rewrite and the lesson pass 1 more each. Returns the text of each run.
   */
  const finish = async () => {
    const texts: string[] = [];
    for (const experiment of (await all()).filter(({ state }) => state === "running")) {
      const text = await textOf(experiment);
      texts.push(text);
      const passes = 1 + Number(text.includes(REWRITE)) + Number(text.includes(LESSON));
      const trials = await store.trials(experiment.id);
      for (const [index, trial] of trials.entries()) {
        const sandboxRunId = randomUUID();
        // The last case of each run did not read its prompt from Ratel.
        if (index === trials.length - 1) fallback.add(sandboxRunId);
        await store.finish(
          trial.id,
          unscored(index < passes ? "pass" : "fail", "scored", {
            sandboxRunId,
            toolCalls: [{ name: "lookup", arguments: { id: 1 }, result: "found", source: "real" }],
            costUsd: index === 0 ? 0.02 : null,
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

test("a run splits the cases, keeps the candidates, and stores one result for each arm on the same cases", async () => {
  const t = await setup();
  const runId = await t.start(["gepa", "ace"]);

  assert.equal(await t.advance(runId), "training");
  assert.equal(await t.advance(runId), "training", "a second job starts nothing again");
  const training = await t.all();
  assert.equal(training.length, 2, "each method scores its draft");
  const run = await getHarnessRun(PROJECT_ID, runId, t.db);
  assert.equal(run?.split?.test.length, TEST_CASES);
  for (const { caseVersions } of training) {
    assert.deepEqual(
      caseVersions.map(({ caseId }) => caseId).sort(),
      run?.split?.validation.map(({ evalCaseId }) => evalCaseId).sort(),
    );
  }
  await t.finish();

  assert.equal(await t.advance(runId), "scoring");
  const batches: HarnessEvaluationRow[] = await t.db.select().from(harnessEvaluations);
  assert.deepEqual(
    batches.map(({ status, score }) => [status, score?.passed, score?.invalid]),
    [
      ["completed", 2, 1],
      ["completed", 2, 1],
    ],
  );
  assert.equal(batches[0]?.score?.cases[0]?.toolCalls, 'lookup({"id":1}) -> found');
  assert.equal((await candidatesOf(runId, t.db)).length, 2);
  const arms = (await t.all()).filter(({ state }) => state === "running");
  assert.equal(arms.length, 4);
  const testIds = run?.split?.test.map(({ evalCaseId }) => evalCaseId).sort();
  for (const { caseVersions } of arms) {
    assert.deepEqual(caseVersions.map(({ caseId }) => caseId).sort(), testIds);
  }
  const texts = await t.finish();
  const both = texts.find((text) => text.includes(REWRITE) && text.includes(LESSON));
  assert.match(both ?? "", /^You are .* first\.\n\n## Playbook\n[\s\S]*\n- Say the date/);
  assert.ok(texts.includes(BASE_TEXT));

  assert.equal(await t.advance(runId), "completed");
  const results = await armResultsOf(runId, t.db);
  const byArm = new Map(results.map((row) => [row.arm, row]));
  assert.equal(results.length, 4);
  const passed: Record<ArmName, number> = { baseline: 1, prompt: 2, playbook: 2, both: 3 };
  for (const [arm, count] of Object.entries(passed) as Array<[ArmName, number]>) {
    const row = byArm.get(arm);
    assert.deepEqual(
      [row?.status, row?.cases, row?.passed, row?.failed, row?.invalid],
      ["completed", TEST_CASES, count, TEST_CASES - 1 - count, 1],
      arm,
    );
    assert.equal(row?.passRate, count / (TEST_CASES - 1));
    assert.equal(row?.costUsd, 0.02, "only the trials that reported a cost");
    assert.equal(row?.latencyMs, 3_000, "a trial that did not read the prompt does not count");
  }
  const history = await listPromptVersions(PROJECT_ID, t.prompt.id, t.db);
  assert.deepEqual(
    history.map(({ text }) => text).sort(),
    [BASE_TEXT, REWRITE].sort(),
    "the texts with a playbook do not stay as versions",
  );
});

test("an arm with no candidate is not run, and a start that repeats pays one time", async () => {
  const t = await setup();
  const runId = await t.start(["ace"]);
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
  assert.deepEqual((await armResultsOf(runId, t.db)).map(({ arm }) => arm).sort(), [
    "baseline",
    "playbook",
  ]);
});

test("a run whose arms do not fit the daily limit starts no sandbox run", async () => {
  const t = await setup({ limit: 4 * TEST_CASES - 1 });
  const runId = await t.start(["gepa", "ace"]);
  assert.equal(await t.advance(runId), "refused");
  const run = await getHarnessRun(PROJECT_ID, runId, t.db);
  assert.equal(run?.outcomeCode, "limit_reached");
  assert.match(run?.outcomeMessage ?? "", /need 24 sandbox runs/);
  assert.deepEqual(await t.all(), []);
});

test("the training leaves the runs of the arms: its scoring is refused, and the arms run", async () => {
  const t = await setup({ limit: 2 * TEST_CASES });
  const runId = await t.start(["gepa"]);
  assert.equal(await t.advance(runId), "scoring");
  const started = await t.all();
  assert.deepEqual(
    started.map(({ caseVersions }) => caseVersions.length),
    [TEST_CASES, TEST_CASES],
  );
});

test("a project that cannot run its agent on the cases is refused with the reason", async () => {
  const cases: Array<[Setup, string, string]> = [
    [{ sandboxesOn: false }, "Refunds", "no_model"],
    [{ consent: false }, "Refunds", "no_content_access"],
    [{}, "Other", "no_eval"],
  ];
  for (const [over, evalName, code] of cases) {
    const t = await setup(over);
    const runId = await t.start(["gepa"], evalName);
    assert.equal(await t.advance(runId), "refused");
    assert.equal((await getHarnessRun(PROJECT_ID, runId, t.db))?.outcomeCode, code);
    assert.deepEqual(await t.all(), []);
  }
});
