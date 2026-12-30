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
import { freeFunds, harnessTraces, seedTurns } from "../../tests/test-support";
import { BASELINE } from "../../trainer";
import { HARNESS_METHODS } from "../index";

const LESSON = "Look up the order before you answer.";

test("a run with ACE stores one playbook candidate, on frozen cases and the real cost limits", async () => {
  const { db } = await createEvalsDb();
  await seedTurns(
    db,
    Array.from({ length: 32 }, (_, minute) => ({ session: `s${Math.floor(minute / 2)}`, minute })),
  );
  const datasets = createDrizzleDatasetStore(db);
  const model = fakeTextModel({
    model: "claude-sonnet-5-6",
    reply: ({ user }) =>
      user.includes("<lessons>")
        ? JSON.stringify({ add: [LESSON] })
        : JSON.stringify({ lessons: [LESSON] }),
  });
  const now = () => new Date();
  const deps: HarnessDeps = {
    scoreRecorded: (run, cases) => deps.evaluate(run, cases, BASELINE),
    db,
    now,
    methods: HARNESS_METHODS,
    prepare: async (run) => {
      const cases = await prepareCases(run, { db, datasets, traces: harnessTraces() });
      if (!cases.ok) return cases;
      const { datasetId, split } = cases;
      return { ok: true, change: { evaluator: "stand-in", datasetId, split } };
    },
    loadCases: (run) => loadHarnessCases(run, { datasets }),
    scoreVersions: async () => ({ ok: true, done: true }),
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
      part: "playbook",
      startedBy: "user_1",
    },
    { db, enabled: async () => true, funds: freeFunds, queue: async () => {} },
  );
  assert.ok(started.ok, JSON.stringify(started));
  assert.deepEqual(await advanceHarnessRun(PROJECT_ID, started.run.id, deps), {
    status: "completed",
  });
  const candidates = await candidatesOf(started.run.id, db);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.kind, "playbook");
  assert.deepEqual(candidates[0]?.playbook?.items, [
    { id: "ace-1", text: LESSON, helpful: 0, harmful: 0 },
  ]);
  assert.match(candidates[0]?.summary ?? "", /passed \d+ of \d+ validation cases/);
  const ended = await getHarnessRun(PROJECT_ID, started.run.id, db);
  assert.ok((ended?.spendUsd ?? 0) > 0, "the run keeps what its calls cost");
});
