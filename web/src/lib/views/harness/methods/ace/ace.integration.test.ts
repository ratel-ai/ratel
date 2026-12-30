import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeTextModel } from "@/lib/readings/models/fake";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { createEvalsDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { loadHarnessCases, prepareCases } from "../../cases";
import { completeWithinBudget } from "../../model";
import { candidatesOf, getHarnessRun } from "../../queries";
import { advanceHarnessRun, type HarnessDeps } from "../../run";
import { startHarnessRun } from "../../start";
import { harnessTraces, seedTurns } from "../../tests/test-support";
import { BASELINE } from "../../trainer";
import { HARNESS_METHODS } from "../index";

const LESSON = "Look up the order before you answer.";

test("a run with ACE stores one playbook candidate, on frozen cases and the real cost limits", async () => {
  const { db } = await createEvalsDb();
  await seedTurns(
    db,
    Array.from({ length: 24 }, (_, minute) => ({ session: `s${Math.floor(minute / 2)}`, minute })),
  );
  const datasets = createDrizzleDatasetStore(db);
  const model = fakeTextModel({
    model: "claude-sonnet-5-6",
    reply: ({ user }) =>
      user.includes("<lessons>")
        ? JSON.stringify({ add: [LESSON] })
        : JSON.stringify({
            lessons: [LESSON],
            helpful: user.includes("[ace-1]") ? ["ace-1"] : [],
            harmful: [],
          }),
  });
  const now = () => new Date();
  const scoreRecorded: HarnessDeps["scoreRecorded"] = (run, cases) =>
    deps.evaluate(run, cases, BASELINE);
  const deps: HarnessDeps = {
    scoreRecorded,
    db,
    now,
    methods: HARNESS_METHODS,
    prepare: async (run) => {
      const cases = await prepareCases(run, { db, datasets, traces: harnessTraces() });
      if (!cases.ok) return cases;
      const { datasetId, split } = cases;
      return { ok: true, change: { evaluator: "stand-in", methods: ["ace"], datasetId, split } };
    },
    loadCases: (run) => loadHarnessCases(run, { datasets }),
    evaluate: async (_run, cases, { playbook }) => {
      const good = playbook?.items.some(({ text }) => text === LESSON) ?? false;
      const [passed, failed] = good ? [cases.length, 0] : [0, cases.length];
      return {
        status: "scored",
        score: {
          passed,
          failed,
          invalid: 0,
          passRate: good ? 1 : 0,
          costUsd: null,
          latencyMs: null,
          cases: cases.map(({ id }) => ({
            caseId: id,
            result: good ? "pass" : "fail",
            reasons: [],
            output: null,
            toolCalls: null,
          })),
        },
      };
    },
    complete: (run, feature, request) =>
      completeWithinBudget(run, feature, request, {
        db,
        now,
        model: () => model,
        dailyBudgetUsd: 10,
      }),
    scoreArms: async () => ({ ok: true, done: true }),
  };
  const started = await startHarnessRun(
    {
      subject: { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID },
      startedBy: "user_1",
    },
    { db, enabled: async () => true, queue: async () => {} },
  );
  assert.ok(started.ok, JSON.stringify(started));
  assert.deepEqual(await advanceHarnessRun(PROJECT_ID, started.run.id, deps), {
    status: "completed",
  });
  const candidates = await candidatesOf(started.run.id, db);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.kind, "playbook");
  const [item, ...others] = candidates[0]?.playbook?.items ?? [];
  assert.deepEqual(others, []);
  assert.equal(item?.id, "ace-1");
  assert.equal(item?.text, LESSON);
  assert.equal(item?.harmful, 0);
  assert.ok((item?.helpful ?? 0) > 0);
  const ended = await getHarnessRun(PROJECT_ID, started.run.id, db);
  assert.ok((ended?.spendUsd ?? 0) > 0, "the run keeps what its calls cost");
});
