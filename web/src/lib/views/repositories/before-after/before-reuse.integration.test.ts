import assert from "node:assert/strict";
import { test } from "node:test";
import { apiKeyPolicy } from "@/lib/platform/api-keys/policy";
import { createDrizzleBaselineStore } from "@/lib/views/evals/adapters/drizzle-baseline-store";
import { createDrizzleCaseStore } from "@/lib/views/evals/adapters/drizzle-case-store";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { createDrizzleEvalStore } from "@/lib/views/evals/adapters/drizzle-eval-store";
import { createDrizzleExperimentStore } from "@/lib/views/evals/adapters/drizzle-experiment-store";
import { currentVersion, type EvalContent } from "@/lib/views/evals/domain/eval";
import { type EvalRunChanges, startEvalRun } from "@/lib/views/evals/eval-runs";
import type { ExperimentDeps } from "@/lib/views/evals/experiments";
import { handleStartEachByKey, type RunsApiDeps } from "@/lib/views/evals/runs-api";
import {
  content,
  createEvalsDb,
  evalContent,
  fakeLibrary,
  fakeTraceSource,
  NO_REFUND,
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

/** The request of `ratel eval run` (CLI 0.6.0) on a default branch, with and with no `ratel.yaml`. */
const CLI = { sandboxVersion: V_BASE };

async function setup(evalOf: Partial<EvalContent> = {}) {
  const { client, db } = await createEvalsDb();
  await client.exec(`
    insert into sandboxes (id, project_id, name) values ('${SANDBOX}', '${PROJECT_ID}', 'support');
    insert into sandbox_versions (id, project_id, sandbox_id, bundle_sha256, bundle_bytes, config)
      values ('${V_BASE}', '${PROJECT_ID}', '${SANDBOX}', '${"0".repeat(64)}', 1, '{}'),
             ('${V_OTHER}', '${PROJECT_ID}', '${SANDBOX}', '${"1".repeat(64)}', 1, '{}');
  `);
  const refunds = await seedEval(db, { content: { trials: 1, ...evalOf } });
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
      params: [
        {
          name: "model",
          type: "enum",
          default: "small",
          description: null,
          options: ["small", "big"],
        },
        { name: "tone", type: "string", default: null, description: null, options: [] },
      ],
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
  const catalog = {
    evals,
    datasets: createDrizzleDatasetStore(db),
    baselines: createDrizzleBaselineStore(db),
  };
  const api: RunsApiDeps = {
    experiments: () => deps,
    advance: () => {},
    track: async () => {},
    publicUrl: (path) => `https://ratel.test${path}`,
    baseline: async () => null,
    offForAll: () => false,
    authenticate: async () => ({
      ok: true,
      projectId: PROJECT_ID,
      apiKeyId: "k1",
      policy: apiKeyPolicy(["*"]),
      rateLimitPerMinute: null,
    }),
    enabled: async () => true,
    organizationIdOf: async () => ORGANIZATION_ID,
    catalog: () => catalog,
  };
  /** A finished run that `POST /api/v1/evals/runs` starts with this body, as the CLI sends it. */
  const runByApi = async (body: Record<string, unknown>) => {
    const request = new Request("http://x", { method: "POST", body: JSON.stringify(body) });
    const answer = await handleStartEachByKey(request, api);
    const { runs: started } = await answer.json();
    assert.equal(answer.status, 201, JSON.stringify(started));
    const id = started[0].experimentId as string;
    await endAll(id);
    return id;
  };
  /** The same, with changes that only the console and MCP can ask for. */
  const runWith = async (changes: EvalRunChanges) => {
    const result = await startEvalRun(
      { projectId: PROJECT_ID, organizationId: ORGANIZATION_ID },
      {
        eval: refunds.id,
        startedBy: "user_1",
        mayCopyContent: true,
        changes: { sandboxVersion: V_BASE, ...changes },
      },
      deps,
    );
    assert.ok(result.ok, JSON.stringify(result));
    await endAll(result.experiment.id);
    return result.experiment.id;
  };
  const endAll = async (id: string) => {
    await client.query(
      "update eval_trials set state = 'done', result = 'pass' where experiment_id = $1",
      [id],
    );
    assert.ok(await experiments.close(id, new Date()));
  };
  const otherDataset = async () => {
    const other = await seedEval(db, { name: "Other" });
    const { datasetId } = currentVersion(other);
    await cases.create({
      projectId: PROJECT_ID,
      evalId: other.id,
      name: "z",
      labels: [],
      content: content(),
      createdBy: "user_1",
    });
    return datasetId;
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
  return { finishedRun, runByApi, runWith, otherDataset, editEval, reused };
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

test("a plain run of the CLI, the API, the console or MCP is reused", async () => {
  const t = await setup();
  for (const body of [CLI, { ...CLI, params: {} }, { ...CLI, params: { model: "small" } }]) {
    const id = await t.runByApi(body);
    assert.equal(await t.reused(), id, JSON.stringify(body));
  }
  for (const changes of [{}, { params: {} }, { trials: 1 }, { rows: [] }, { prompts: {} }]) {
    const id = await t.runWith(changes);
    assert.equal(await t.reused(), id, JSON.stringify(changes));
  }
});

test("a run that measured something else is not reused", async () => {
  const t = await setup({ params: { tone: "short" } });
  assert.equal(await t.reused(), null);
  await t.runByApi({ ...CLI, params: { model: "big" } });
  assert.equal(await t.reused(), null, "another model");
  const dataset = await t.otherDataset();
  const others: EvalRunChanges[] = [
    { params: { tone: "long" } },
    { matrix: { model: ["big", "small"] } },
    { matrix: { model: ["big"] } },
    { prompts: { system: "77777777-7777-4777-8777-777777777777" } },
    { trials: 2 },
    { scorers: [NO_REFUND] },
    {
      rows: [
        { kind: "values", name: "more", row: { values: { message: "hi" }, expectedOutput: null } },
      ],
    },
    { dataset },
  ];
  for (const changes of others) {
    await t.runWith(changes);
    assert.equal(await t.reused(), null, JSON.stringify(changes));
  }
  const plain = await t.runByApi({ ...CLI, params: { model: "small", tone: "short" } });
  assert.equal(await t.reused(), plain);
});

test("an eval with a matrix reuses a run of the same variants, and no run without them", async () => {
  const t = await setup({ matrix: { model: ["small", "big"] } });
  // The API reads a request with no matrix as "no matrix": the run has no variant.
  await t.runByApi(CLI);
  assert.equal(await t.reused(), null);
  await t.runWith({ matrix: { model: ["small"] } });
  assert.equal(await t.reused(), null);
  const same = await t.runWith({ matrix: { model: ["big", "small"] } });
  assert.equal(await t.reused(), same);
});
