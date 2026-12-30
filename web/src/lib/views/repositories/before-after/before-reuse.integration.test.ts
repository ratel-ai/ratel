import assert from "node:assert/strict";
import { test } from "node:test";
import { createDrizzleCaseStore } from "@/lib/views/evals/adapters/drizzle-case-store";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { createDrizzleEvalStore } from "@/lib/views/evals/adapters/drizzle-eval-store";
import { createDrizzleExperimentStore } from "@/lib/views/evals/adapters/drizzle-experiment-store";
import { currentVersion } from "@/lib/views/evals/domain/eval";
import type { ExperimentDeps } from "@/lib/views/evals/experiments";
import {
  content,
  createEvalsDb,
  evalContent,
  fakeLibrary,
  fakeTraceSource,
  ORGANIZATION_ID,
  PROJECT_ID,
  seedEval,
} from "@/lib/views/evals/tests/support";
import type { SandboxVersionSummary } from "@/lib/views/sandboxes";
import { evalRuns, MAX_REUSED_INVALID_SHARE } from "./evals";

/**
 * A pull request check runs its evals on the before version only when that version has no valid
 * finished run of the same eval version: a reused run costs no VM start.
 */

const SANDBOX = "55555555-5555-4555-8555-555555555555";
const V_BASE = "66666666-6666-4666-8666-666666666661";
const V_OTHER = "66666666-6666-4666-8666-666666666662";

async function setup() {
  const { client, db } = await createEvalsDb();
  await client.exec(`
    insert into sandboxes (id, project_id, name) values ('${SANDBOX}', '${PROJECT_ID}', 'support');
    insert into sandbox_versions (id, project_id, sandbox_id, bundle_sha256, bundle_bytes, config)
      values ('${V_BASE}', '${PROJECT_ID}', '${SANDBOX}', '${"0".repeat(64)}', 1, '{}'),
             ('${V_OTHER}', '${PROJECT_ID}', '${SANDBOX}', '${"1".repeat(64)}', 1, '{}');
  `);
  const refunds = await seedEval(db, { content: { trials: 1 } });
  const cases = createDrizzleCaseStore(db);
  for (const name of ["a", "b", "c", "d", "e"]) {
    await cases.create({
      projectId: PROJECT_ID,
      evalId: refunds.id,
      name,
      labels: [],
      content: content(),
      createdBy: "user_1",
    });
  }
  const summary = (id: string) =>
    ({
      id,
      projectId: PROJECT_ID,
      sandboxId: SANDBOX,
      name: "support",
      git: null,
      status: "ready",
      createdAt: new Date(),
      tools: [{ name: "refund_order", sideEffect: true }],
      params: [],
    }) as SandboxVersionSummary;
  const experiments = createDrizzleExperimentStore(db);
  const evals = createDrizzleEvalStore(db);
  const deps: ExperimentDeps = {
    cases,
    evals,
    datasets: createDrizzleDatasetStore(db),
    traces: fakeTraceSource(),
    library: fakeLibrary(),
    experiments,
    sandboxes: {
      enabled: async () => true,
      listVersions: async () => [summary(V_BASE), summary(V_OTHER)],
      getVersion: async (_, id) => summary(id),
      startRun: async () => {
        throw new Error("no trial starts in this test");
      },
      getRun: async () => null,
    },
    judge: {} as ExperimentDeps["judge"],
    now: () => new Date(),
  };
  const runs = evalRuns(deps, {
    organizationOf: async () => ORGANIZATION_ID,
    mayCopyContent: async () => true,
  });
  /** A finished run of the eval on the version, with these results of its five trials. */
  const finishedRun = async (versionId: string, results: string[]) => {
    const [started] = await runs.start(PROJECT_ID, [refunds.id], versionId, "run");
    assert.ok(started?.experimentId, JSON.stringify(started));
    const trials = await experiments.trials(started.experimentId);
    assert.equal(trials.length, results.length);
    for (const [index, trial] of trials.entries()) {
      await client.query("update eval_trials set state = 'done', result = $2 where id = $1", [
        trial.id,
        results[index],
      ]);
    }
    assert.ok(await experiments.close(started.experimentId, new Date()));
    return started.experimentId;
  };
  /** The same, as a person starts it with changes for that run only. */
  const changedRun = async (changes: Record<string, unknown>) => {
    const id = await finishedRun(V_BASE, ["pass", "pass", "pass", "pass", "pass"]);
    await client.query("update eval_experiments set changes = changes || $2 where id = $1", [
      id,
      JSON.stringify(changes),
    ]);
  };
  const editEval = async () => {
    const definition = await evals.get(PROJECT_ID, refunds.id);
    assert.ok(definition);
    const version = currentVersion(definition);
    const edited = await evals.update(
      PROJECT_ID,
      refunds.id,
      {
        name: definition.name,
        taskId: null,
        content: evalContent({ datasetId: version.datasetId, trials: 1, scorers: [] }),
      },
      version.id,
      { userId: "user_1", now: new Date() },
    );
    assert.equal(typeof edited, "object");
  };
  const reused = () => runs.finished(PROJECT_ID, refunds.id, V_BASE);
  return { finishedRun, changedRun, editEval, reused };
}

test("a valid finished run of the same eval version on the before version is reused", async () => {
  const t = await setup();
  const valid = await t.finishedRun(V_BASE, ["pass", "fail", "pass", "pass", "invalid"]);
  await t.finishedRun(V_OTHER, ["pass", "pass", "pass", "pass", "pass"]);
  assert.equal(await t.reused(), valid);
});

test("a run with too many invalid trials is not reused: an older valid run is, else none", async () => {
  assert.ok(MAX_REUSED_INVALID_SHARE >= 0.2 && MAX_REUSED_INVALID_SHARE < 0.4);
  const t = await setup();
  await t.finishedRun(V_BASE, ["invalid", "invalid", "pass", "pass", "pass"]);
  assert.equal(await t.reused(), null, "two of five trials are invalid");
  const valid = await t.finishedRun(V_BASE, ["pass", "pass", "pass", "pass", "pass"]);
  await t.finishedRun(V_BASE, ["invalid", "invalid", "invalid", "invalid", "invalid"]);
  assert.equal(await t.reused(), valid, "the newest valid run, not the newest run");
});

test("a run of an older version of the eval is not reused", async () => {
  const t = await setup();
  await t.finishedRun(V_BASE, ["pass", "pass", "pass", "pass", "pass"]);
  await t.editEval();
  assert.equal(await t.reused(), null);
});

test("a run with other params, prompts or rows is not reused: its cost and time say nothing here", async () => {
  const t = await setup();
  for (const changes of [
    { params: { model: "big" } },
    { matrix: { model: ["big", "small"] } },
    { prompts: { system: "v2" } },
    { trials: 5 },
    { scorers: true },
    { addedRows: 1 },
    { datasetId: V_OTHER },
  ]) {
    await t.changedRun(changes);
    assert.equal(await t.reused(), null, JSON.stringify(changes));
  }
});
