import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { createDrizzleCaseStore } from "@/lib/views/evals/adapters/drizzle-case-store";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { createDrizzleEvalStore } from "@/lib/views/evals/adapters/drizzle-eval-store";
import { createDrizzleExperimentStore } from "@/lib/views/evals/adapters/drizzle-experiment-store";
import { unscored } from "@/lib/views/evals/domain/experiment";
import type { ExperimentDeps } from "@/lib/views/evals/experiments";
import {
  content,
  createEvalsDb,
  fakeLibrary,
  fakeTraceSource,
  ORGANIZATION_ID,
  PROJECT_ID,
  seedEval,
} from "@/lib/views/evals/tests/support";
import type { RunConfigReads } from "@/lib/views/sandboxes";
import { MIN_TEST_CASES } from "../domain/result";
import { fixTestFacts } from "../facts";
import { endFinishedTests } from "../register";
import { fixTests } from "../schema";
import { type FixTestDeps, type PromptTestSubject, startFixTest } from "../start";

const SUBJECT = { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID };
const BASE = "77777777-7777-4777-8777-777777777771";
const CAND = "77777777-7777-4777-8777-777777777772";
const VERSION = {
  id: "66666666-6666-4666-8666-666666666661",
  projectId: PROJECT_ID,
  sandboxId: "66666666-6666-4666-8666-666666666669",
  name: "support-demo",
  git: { commit: "a".repeat(40), dirty: false },
  status: "ready" as const,
  createdAt: new Date(),
  tools: [],
  params: [],
};
const FIX: PromptTestSubject = {
  fixId: "prompt:p1",
  promptName: "support",
  versionKey: "vk-1",
  baseline: { versionId: BASE, label: "v3" },
  candidate: { versionId: CAND, label: "candidate on v3" },
};

type Setup = { rows?: number; runsToday?: number; limit?: number };

async function setup(over: Setup = {}) {
  const { db } = await createEvalsDb();
  const cases = createDrizzleCaseStore(db);
  const experiments: ExperimentDeps = {
    cases,
    evals: createDrizzleEvalStore(db),
    datasets: createDrizzleDatasetStore(db),
    traces: fakeTraceSource(),
    library: fakeLibrary(),
    experiments: createDrizzleExperimentStore(db),
    sandboxes: {
      places: async () => 4,
      enabled: async () => true,
      listVersions: async () => [VERSION],
      getVersion: async () => VERSION,
      startRun: async () => {
        throw new Error("trials end by hand in these tests");
      },
      getRun: async () => null,
    },
    judge: {} as ExperimentDeps["judge"],
    now: () => new Date(),
  };
  const refunds = await seedEval(db, { content: { sandboxName: "support-demo", trials: 1 } });
  for (let i = 0; i < (over.rows ?? MIN_TEST_CASES); i += 1) {
    await cases.create({
      projectId: PROJECT_ID,
      evalId: refunds.id,
      name: `row ${i}`,
      labels: [],
      content: content({ input: { message: `ask ${i}` } }),
      createdBy: "user_1",
    });
  }
  /** The reads each sandbox run made: by default it read its pinned version from Ratel. */
  const reads = new Map<string, RunConfigReads>();
  const deps: FixTestDeps = {
    db,
    experiments,
    limits: {
      check: async (_subject, limit, { current, amount = 1 }) =>
        current + amount <= (over.limit ?? 5_000)
          ? { ok: true }
          : {
              ok: false,
              limit,
              max: over.limit ?? 0,
              current,
              message: `The limit ${limit} (${over.limit}) is reached.`,
            },
    },
    runsToday: async () => over.runsToday ?? 0,
    configReads: async (runs) =>
      new Map(
        runs.map((run) => [
          run.id,
          reads.get(run.id) ?? { pins: run.promptPins ?? {}, reads: [], warning: null },
        ]),
      ),
    mayCopyContent: async () => true,
  };
  /** Ends every trial of a test's run: `fail` names the rows that fail; the run read `read`. */
  const finish = async (
    experimentId: string,
    fail: (name: string) => boolean,
    read: "pinned" | "fallback" = "pinned",
  ) => {
    const run = await experiments.experiments.get(PROJECT_ID, experimentId);
    assert.ok(run);
    const pins = run.changes.prompts ?? {};
    for (const trial of await experiments.experiments.trials(experimentId)) {
      const sandboxRunId = randomUUID();
      const name =
        run.caseVersions.find((one) => one.versionId === trial.caseVersionId)?.name ?? "";
      reads.set(sandboxRunId, {
        pins,
        reads:
          read === "pinned"
            ? [
                {
                  at: new Date(),
                  ok: true,
                  reason: null,
                  prompts: Object.entries(pins).map(([promptName, versionId]) => ({
                    name: promptName,
                    version: 3,
                    versionId,
                    pinned: true,
                  })),
                },
              ]
            : [],
        warning: null,
      });
      await experiments.experiments.finish(
        trial.id,
        unscored(fail(name) ? "fail" : "pass", "scored", { sandboxRunId }),
      );
    }
    assert.ok(await experiments.experiments.close(experimentId, new Date()));
  };
  const testable = new Map([[FIX.fixId, { versionKey: FIX.versionKey }]]);
  const facts = async () =>
    (await fixTestFacts(PROJECT_ID, testable, { ...deps, experiments: () => experiments })).get(
      FIX.fixId,
    );
  return { db, deps, experiments, refunds, finish, facts };
}

test("a fix test starts a baseline and a candidate run of the named eval, each pinned, on the same rows", async () => {
  const t = await setup();
  const { row, created } = await startFixTest(
    { subject: SUBJECT, fix: FIX, evalName: "Refunds", startedBy: "auto" },
    t.deps,
  );
  assert.equal(created, true);
  assert.equal(row.status, "running");
  assert.ok(row.baselineExperimentId && row.candidateExperimentId);
  const baseline = await t.experiments.experiments.get(PROJECT_ID, row.baselineExperimentId);
  const candidate = await t.experiments.experiments.get(PROJECT_ID, row.candidateExperimentId);
  assert.deepEqual(baseline?.changes.prompts, { support: BASE });
  assert.deepEqual(candidate?.changes.prompts, { support: CAND });
  assert.deepEqual(
    baseline?.caseVersions.map((one) => one.versionId),
    candidate?.caseVersions.map((one) => one.versionId),
  );
  assert.equal((await t.facts())?.state, "running");
});

test("a second start of the same fix and key starts nothing new", async () => {
  const t = await setup();
  const first = await startFixTest(
    { subject: SUBJECT, fix: FIX, evalName: "Refunds", startedBy: "auto" },
    t.deps,
  );
  const again = await Promise.all([
    startFixTest({ subject: SUBJECT, fix: FIX, evalName: "Refunds", startedBy: "auto" }, t.deps),
    startFixTest({ subject: SUBJECT, fix: FIX, evalName: "Refunds", startedBy: "user_1" }, t.deps),
  ]);
  for (const one of again) {
    assert.equal(one.created, false);
    assert.equal(one.row.id, first.row.id);
  }
  assert.equal((await t.experiments.experiments.list(PROJECT_ID, 10)).length, 2);
});

test("with no eval known to read the prompt, the test is not started and says why", async () => {
  const t = await setup();
  const { row } = await startFixTest({ subject: SUBJECT, fix: FIX, startedBy: "auto" }, t.deps);
  assert.equal(row.status, "refused");
  assert.equal(row.refusalCode, "no_eval");
  const view = await t.facts();
  assert.equal(view?.state, "none");
  assert.match(view?.nextAction ?? "", /No sandbox eval is known to use the prompt support/);
  assert.equal(view?.method, null, "no eval: no method to show");
  assert.doesNotMatch(view?.nextAction ?? "", /Fix this/);
});

test("an eval whose last run read the prompt from Ratel is chosen on its own", async () => {
  const t = await setup();
  const first = await startFixTest(
    { subject: SUBJECT, fix: FIX, evalName: "Refunds", startedBy: "auto" },
    t.deps,
  );
  await t.finish(first.row.baselineExperimentId as string, () => false);
  const other = { ...FIX, fixId: "prompt:p2" };
  const { row } = await startFixTest({ subject: SUBJECT, fix: other, startedBy: "auto" }, t.deps);
  assert.equal(row.evalName, "Refunds");
  assert.equal(row.status, "running");
});

test("a daily run budget too small for both runs refuses the test before any run starts", async () => {
  const t = await setup({ runsToday: 8, limit: 10 });
  const { row } = await startFixTest(
    { subject: SUBJECT, fix: FIX, evalName: "Refunds", startedBy: "auto" },
    t.deps,
  );
  assert.equal(row.status, "refused");
  assert.equal(row.refusalCode, "limit_reached");
  assert.match(row.refusalMessage ?? "", /needs 10 sandbox runs.*sandbox_runs_per_day/);
  assert.equal((await t.experiments.experiments.list(PROJECT_ID, 10)).length, 0);
  assert.equal((await t.facts())?.state, "refused");
  // A person starts it again when the budget allows; the refused test is replaced.
  const roomy = { ...t.deps, runsToday: async () => 0 };
  const retried = await startFixTest(
    { subject: SUBJECT, fix: FIX, evalName: "Refunds", startedBy: "user_1", retry: true },
    roomy,
  );
  assert.equal(retried.row.status, "running");
});

test("both runs done with verified versions, enough cases and a fixed case: every gate passes", async () => {
  const t = await setup();
  const { row } = await startFixTest(
    { subject: SUBJECT, fix: FIX, evalName: "Refunds", startedBy: "auto" },
    t.deps,
  );
  await t.finish(row.baselineExperimentId as string, (name) => name === "row 0");
  await t.finish(row.candidateExperimentId as string, () => false);
  const view = await t.facts();
  assert.equal(view?.state, "done");
  assert.equal(view?.passed, true, JSON.stringify(view?.gates));
  assert.deepEqual(
    view?.changed.fixed.map((one) => one.name),
    ["row 0"],
  );
  assert.match(view?.links.comparison ?? "", new RegExp(`against=${row.baselineExperimentId}`));
  assert.equal(Object.keys(view?.trialLinks ?? {}).length, MIN_TEST_CASES);
});

test("a candidate that used the code fallback, or a regression, fails its gate", async () => {
  const t = await setup();
  const { row } = await startFixTest(
    { subject: SUBJECT, fix: FIX, evalName: "Refunds", startedBy: "auto" },
    t.deps,
  );
  await t.finish(row.baselineExperimentId as string, () => false);
  await t.finish(row.candidateExperimentId as string, (name) => name === "row 1", "fallback");
  const view = await t.facts();
  assert.equal(view?.passed, false);
  const failed = view?.gates.filter((gate) => !gate.ok).map((gate) => gate.code);
  assert.deepEqual(failed, ["versions", "regressions", "gain"]);
});

test("too few rows fail the coverage gate", async () => {
  const t = await setup({ rows: 3 });
  const { row } = await startFixTest(
    { subject: SUBJECT, fix: FIX, evalName: "Refunds", startedBy: "auto" },
    t.deps,
  );
  await t.finish(row.baselineExperimentId as string, () => false);
  await t.finish(row.candidateExperimentId as string, () => false);
  const gate = (await t.facts())?.gates.find((one) => one.code === "coverage");
  assert.equal(gate?.ok, false);
  assert.match(gate?.text ?? "", /Only 3 of 5/);
});

test("a new eval version makes the finished test stale", async () => {
  const t = await setup();
  const { row } = await startFixTest(
    { subject: SUBJECT, fix: FIX, evalName: "Refunds", startedBy: "auto" },
    t.deps,
  );
  await t.finish(row.baselineExperimentId as string, () => false);
  await t.finish(row.candidateExperimentId as string, () => false);
  const [refunds] = await t.experiments.evals.list(PROJECT_ID);
  assert.ok(refunds);
  const newest = refunds.versions[0];
  assert.ok(newest);
  const { id: _id, evalId: _evalId, number: _n, createdBy: _by, createdAt: _at, ...rest } = newest;
  const edited = await createDrizzleEvalStore(t.db).update(
    PROJECT_ID,
    refunds.id,
    { name: refunds.name, taskId: refunds.taskId, content: { ...rest, trials: 2 } },
    newest.id,
    { userId: "user_1", now: new Date() },
  );
  assert.equal(typeof edited, "object");
  const view = await t.facts();
  assert.equal(view?.gates.find((one) => one.code === "inputs")?.ok, false);
});

test("the drain step ends a test when both runs ended, once, and queues the reconcile", async () => {
  const t = await setup();
  const { row } = await startFixTest(
    { subject: SUBJECT, fix: FIX, evalName: "Refunds", startedBy: "auto" },
    t.deps,
  );
  const queued: string[] = [];
  const step = () =>
    endFinishedTests({
      db: t.db,
      experiments: t.experiments.experiments,
      queue: async (projectId) => {
        queued.push(projectId);
      },
      now: () => new Date(),
    });
  assert.deepEqual(await step(), { endedTests: 0 });
  await t.finish(row.baselineExperimentId as string, () => false);
  assert.deepEqual(await step(), { endedTests: 0 }, "the candidate still runs");
  await t.finish(row.candidateExperimentId as string, () => false);
  assert.deepEqual(await step(), { endedTests: 1 });
  assert.deepEqual(await step(), { endedTests: 0 });
  assert.deepEqual(queued, [PROJECT_ID]);
});

test("a person's retry starts a new test after one that ended, and after a start that never ended", async () => {
  const t = await setup();
  const ask = { subject: SUBJECT, fix: FIX, evalName: "Refunds", startedBy: "user_1" };
  const first = await startFixTest(ask, t.deps);
  assert.equal((await startFixTest({ ...ask, retry: true }, t.deps)).created, false, "it runs");
  await t.finish(first.row.baselineExperimentId as string, () => false);
  await t.finish(first.row.candidateExperimentId as string, () => false);
  await t.db.update(fixTests).set({ status: "completed" }).where(eq(fixTests.id, first.row.id));
  const again = await startFixTest({ ...ask, retry: true }, t.deps);
  assert.equal(again.created, true);
  assert.notEqual(again.row.id, first.row.id);
  // A start that died before its runs: the drain step skips it, a retry after 10 minutes replaces it.
  await t.db
    .update(fixTests)
    .set({
      baselineExperimentId: null,
      candidateExperimentId: null,
      createdAt: new Date(Date.now() - 11 * 60_000),
    })
    .where(eq(fixTests.id, again.row.id));
  const step = await endFinishedTests({
    db: t.db,
    experiments: t.experiments.experiments,
    queue: async () => {},
    now: () => new Date(),
  });
  assert.deepEqual(step, { endedTests: 0 });
  assert.equal((await startFixTest({ ...ask, retry: true }, t.deps)).created, true);
});

test("a start that throws is kept as refused, never left running", async () => {
  const t = await setup();
  const broken: FixTestDeps = {
    ...t.deps,
    experiments: {
      ...t.experiments,
      experiments: {
        ...t.experiments.experiments,
        create: async () => {
          throw new Error("database gone");
        },
      },
    },
  };
  const { row } = await startFixTest(
    { subject: SUBJECT, fix: FIX, evalName: "Refunds", startedBy: "auto" },
    broken,
  );
  assert.equal(row.status, "refused");
  assert.equal(row.refusalCode, "start_failed");
});
