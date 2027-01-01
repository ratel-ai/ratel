import assert from "node:assert/strict";
import { test } from "node:test";
import type { SandboxVersionSummary } from "@/lib/views/sandboxes";
import type { Scorer } from "@/lib/views/scorers/types";
import { createDrizzleBaselineStore } from "../adapters/drizzle-baseline-store";
import { createDrizzleCaseStore } from "../adapters/drizzle-case-store";
import { createDrizzleDatasetStore } from "../adapters/drizzle-dataset-store";
import { createDrizzleEvalStore } from "../adapters/drizzle-eval-store";
import { createDrizzleExperimentStore } from "../adapters/drizzle-experiment-store";
import { compareWithBaseline, pinBaseline } from "../baseline";
import { datasetQuerySchema } from "../domain/dataset";
import { datasetOf, type EvalScorer } from "../domain/eval";
import { paramsOfTrial } from "../domain/experiment";
import { startEachEvalRun, startEvalRun } from "../eval-runs";
import { advanceExperiment, type ExperimentDeps, startExperiment } from "../experiments";
import {
  content,
  createEvalsDb,
  fakeLibrary,
  fakeTraceSource,
  NO_REFUND,
  ORGANIZATION_ID,
  PROJECT_ID,
  seedEval,
} from "./support";

const SUBJECT = { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID };
const PROJECT_SCORER = "c0000000-0000-4000-8000-000000000001";
const PARAMS: SandboxVersionSummary["params"] = [
  { name: "model", type: "string", default: null, description: null, options: [] },
  { name: "depth", type: "number", default: 1, description: null, options: [] },
];
const NEWEST = version("66666666-6666-4666-8666-666666666661", "support-demo", 3);
const OLDER = version("66666666-6666-4666-8666-666666666662", "support-demo", 2);
const OTHER = version("66666666-6666-4666-8666-666666666663", "billing", 1);

function version(id: string, name: string, minute: number): SandboxVersionSummary {
  return {
    id,
    projectId: PROJECT_ID,
    sandboxId: `${id.slice(0, -1)}9`,
    name,
    git: { commit: String(minute).repeat(40).slice(0, 40), dirty: false },
    status: "ready",
    createdAt: new Date(Date.UTC(2026, 10, 27, 10, minute)),
    tools: [],
    params: PARAMS,
  };
}

const LIBRARY_SCORER = {
  id: PROJECT_SCORER,
  projectId: PROJECT_ID,
  name: "Short answer",
  kind: "check",
  config: { path: "output_tokens", op: "lte", value: 200 },
  filter: {},
  tasks: null,
  sampleRate: 100,
  enabled: true,
  createdAt: new Date(0),
  updatedAt: new Date(0),
} as unknown as Scorer;

const FROM_LIBRARY: EvalScorer = {
  id: "short",
  name: "Short answer",
  gating: false,
  // The copy of the save. The run reads the library again.
  definition: { kind: "check", config: { path: "output_tokens", op: "lte", value: 999 } },
  ref: { source: "project", scorerId: PROJECT_SCORER },
};
const PREDEFINED: EvalScorer = {
  id: "lookup",
  name: "Tool was called",
  gating: false,
  definition: { kind: "check", config: { path: "tools", op: "contains", value: "x" } },
  ref: { source: "predefined", key: "expected_tool", settings: { tool: "lookup_order" } },
};

async function setup() {
  const { db, client } = await createEvalsDb();
  const datasets = createDrizzleDatasetStore(db);
  const cases = createDrizzleCaseStore(db);
  const deps: ExperimentDeps = {
    cases,
    evals: createDrizzleEvalStore(db),
    datasets,
    traces: fakeTraceSource(),
    library: fakeLibrary({ projectScorers: async () => [LIBRARY_SCORER] }),
    experiments: createDrizzleExperimentStore(db),
    sandboxes: {
      enabled: async () => true,
      listVersions: async () => [NEWEST, OLDER, OTHER],
      getVersion: async (_, id) => [NEWEST, OLDER, OTHER].find((one) => one.id === id) ?? null,
      startRun: async () => {
        throw new Error("no trial starts in these tests");
      },
      getRun: async () => null,
    },
    judge: {} as ExperimentDeps["judge"],
    now: () => new Date(),
  };
  const refunds = await seedEval(db, {
    content: { sandboxName: "support-demo", scorers: [NO_REFUND, FROM_LIBRARY, PREDEFINED] },
  });
  for (const name of ["a", "b"]) {
    await cases.create({
      projectId: PROJECT_ID,
      evalId: refunds.id,
      name,
      labels: [],
      content: content({ input: { message: name } }),
      createdBy: "user_1",
    });
  }
  const start = (changes: Parameters<typeof startEvalRun>[1]["changes"] = {}) =>
    startEvalRun(
      SUBJECT,
      { mayCopyContent: true, eval: "Refunds", startedBy: "user_1", changes },
      deps,
    );
  return { db, client, deps, datasets, cases, refunds, start };
}

test("a run of one eval freezes its version, its rows, a snapshot of each scorer and its runtime", async () => {
  const { deps, refunds, start } = await setup();
  const result = await start();
  assert.ok(result.ok, result.ok ? "" : result.message);
  const run = result.experiment;
  assert.equal(run.evalId, refunds.id);
  assert.equal(run.datasetId, datasetOf(refunds));
  assert.equal(run.sandboxVersionId, NEWEST.id);
  assert.deepEqual(run.variants, []);
  assert.deepEqual(
    run.evalVersions.map(({ evalId, number, trials }) => [evalId, number, trials]),
    [[refunds.id, 1, 3]],
  );
  assert.equal(run.caseVersions.length, 2);
  const snapshots = run.scorerSnapshots[run.caseVersions[0]?.versionId ?? ""] ?? [];
  assert.deepEqual(
    snapshots.map(({ id, definition }) => [id, definition.config]),
    [
      ["no-refund", NO_REFUND.definition.config],
      ["short", { path: "output_tokens", op: "lte", value: 200 }],
      ["lookup", { path: "tools", op: "eq", value: "lookup_order" }],
    ],
  );
  assert.ok(snapshots.every(({ hash }) => hash.length === 64));
  assert.equal((await deps.experiments.trials(run.id)).length, 6);
});

test("the eval can pin a runtime version, and a run can choose another one of its sandbox", async () => {
  const { db, refunds, start } = await setup();
  await createDrizzleEvalStore(db).update(
    PROJECT_ID,
    refunds.id,
    {
      name: "Refunds",
      taskId: null,
      content: { ...refunds.versions[0], sandboxVersionId: OLDER.id } as never,
    },
    refunds.versions[0]?.id ?? "",
    { userId: "user_1", now: new Date() },
  );
  const pinned = await start();
  assert.equal(pinned.ok && pinned.experiment.sandboxVersionId, OLDER.id);
  const chosen = await start({ sandboxVersion: NEWEST.id });
  assert.equal(chosen.ok && chosen.experiment.sandboxVersionId, NEWEST.id);
  assert.deepEqual(chosen.ok && chosen.experiment.changes, { sandboxVersionId: NEWEST.id });
  const wrong = await start({ sandboxVersion: OTHER.id });
  assert.equal(wrong.ok ? null : wrong.reason, "wrong_sandbox");
});

test("a run by name never takes a version of a pull request; its id does", async () => {
  const { deps, start } = await setup();
  const pullRequest = {
    ...NEWEST,
    id: "99999999-9999-4999-8999-999999999991",
    origin: { branch: "fix/refund", pullRequest: 12, pullRequestTitle: null },
    onlyById: true,
  };
  const all = [pullRequest, NEWEST, OLDER, OTHER];
  deps.sandboxes.listVersions = async () => all;
  deps.sandboxes.getVersion = async (_, id) => all.find((one) => one.id === id) ?? null;
  for (const changes of [{}, { sandboxVersion: "latest" }]) {
    const run = await start(changes);
    assert.equal(run.ok ? run.experiment.sandboxVersionId : run.message, NEWEST.id);
  }
  const named = await start({ sandboxVersion: pullRequest.id });
  assert.equal(named.ok ? named.experiment.sandboxVersionId : named.message, pullRequest.id);

  deps.sandboxes.listVersions = async () => [pullRequest, OTHER];
  const refused = await start();
  assert.ok(!refused.ok);
  assert.equal(refused.reason, "not_ready");
  assert.equal(refused.onlyById, true);
  assert.match(refused.message, /has no ready version of the default branch/);
  assert.match(refused.message, /99999999-9999-4999-8999-999999999991 \(pull request #12\)/);
});

test("a pinned or building version that is not ready says its status: a push does not help it", async () => {
  const { db, deps, refunds, start } = await setup();
  const preparing = { ...OLDER, status: "preparing" as const };
  deps.sandboxes.listVersions = async () => [NEWEST, preparing, OTHER];
  deps.sandboxes.getVersion = async (_, id) =>
    [NEWEST, preparing, OTHER].find((one) => one.id === id) ?? null;
  await createDrizzleEvalStore(db).update(
    PROJECT_ID,
    refunds.id,
    {
      name: "Refunds",
      taskId: null,
      content: { ...refunds.versions[0], sandboxVersionId: preparing.id } as never,
    },
    refunds.versions[0]?.id ?? "",
    { userId: "user_1", now: new Date() },
  );
  const pinned = await start();
  assert.equal(pinned.ok ? null : pinned.reason, "not_ready");
  assert.equal(pinned.ok ? null : pinned.versionStatus, "preparing");
  assert.match(pinned.ok ? "" : pinned.message, /Wait until it is ready/);

  // No version is ready yet, and the newest is building: wait for it, no push.
  const building = { ...NEWEST, status: "uploaded" as const };
  deps.sandboxes.listVersions = async () => [building, OTHER];
  const latest = await start({ sandboxVersion: "latest" });
  assert.equal(latest.ok ? null : latest.reason, "not_ready");
  assert.equal(latest.ok ? null : latest.versionStatus, "uploaded");
  assert.doesNotMatch(latest.ok ? "" : latest.message, /Push one/);
});

test("a run changes the dataset, the rows, the scorers, the params and the trials for itself only", async () => {
  const { deps, datasets, refunds, start } = await setup();
  const other = await datasets.create({
    projectId: PROJECT_ID,
    name: "Typed asks",
    description: null,
    query: { kind: "fixed" },
    createdBy: "user_1",
  });
  if (other === "name_taken") throw new Error("taken");
  await datasets.addRows(
    PROJECT_ID,
    other.id,
    [{ kind: "values", name: "v", row: { values: { order: "A1" }, expectedOutput: null } }],
    "user_1",
  );
  const result = await start({
    dataset: "Typed asks",
    rows: [
      { kind: "values", name: "extra", row: { values: { order: "B2" }, expectedOutput: null } },
    ],
    scorers: [NO_REFUND],
    params: { model: "small" },
    trials: 1,
  });
  assert.ok(result.ok, result.ok ? "" : result.message);
  const run = result.experiment;
  assert.equal(run.datasetId, other.id);
  assert.deepEqual(run.caseVersions.map(({ name }) => name).sort(), ["extra", "v"]);
  assert.deepEqual(run.params, { model: "small" });
  assert.equal(run.trialsPerCase, 1);
  assert.deepEqual(
    Object.values(run.scorerSnapshots)[0]?.map(({ id }) => id),
    ["no-refund"],
  );
  assert.deepEqual(run.changes, {
    datasetId: other.id,
    addedRows: 1,
    scorers: true,
    params: { model: "small" },
    trials: 1,
  });
  // The extra row is not a row of the dataset, and the eval did not change.
  assert.deepEqual(
    (await datasets.rows(PROJECT_ID, other.id)).map(({ name }) => name),
    ["v"],
  );
  const [same] = await deps.evals.list(PROJECT_ID);
  assert.equal(same?.versions.length, refunds.versions.length);
});

test("a matrix run stores one variant for each combination, and each trial gets the params of its variant", async () => {
  const { deps, start } = await setup();
  const result = await start({ matrix: { model: ["small", "large"], depth: [1, 2] }, trials: 1 });
  assert.ok(result.ok, result.ok ? "" : result.message);
  const run = result.experiment;
  assert.deepEqual(
    run.variants.map(({ index, params }) => [index, params]),
    [
      [0, { model: "small", depth: 1 }],
      [1, { model: "small", depth: 2 }],
      [2, { model: "large", depth: 1 }],
      [3, { model: "large", depth: 2 }],
    ],
  );
  const trials = await deps.experiments.trials(run.id);
  assert.equal(trials.length, 2 * 4);
  const last = trials.find(({ variant }) => variant === 3);
  assert.deepEqual(last && paramsOfTrial(run, last), { model: "large", depth: 2 });
});

test("a matrix over 12 combinations, or with a param that the runtime does not declare, is refused", async () => {
  const { start } = await setup();
  const big = await start({ matrix: { depth: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13] } });
  assert.equal(big.ok ? null : big.reason, "invalid_params");
  assert.match(big.ok ? "" : big.message, /13 combinations.*at most 12/);
  const unknown = await start({ matrix: { temperature: [0, 1] } });
  assert.match(unknown.ok ? "" : unknown.message, /does not declare the param temperature/);
  const typed = await start({ matrix: { depth: ["deep"] } });
  assert.match(typed.ok ? "" : typed.message, /depth must be a number/);
});

test("a run over the trial limit says what makes it smaller, for its own size", async () => {
  const { start } = await setup();
  const rows = (length: number) =>
    Array.from({ length }, (_, n) => ({
      kind: "values" as const,
      name: `row ${n}`,
      row: { values: { x: n }, expectedOutput: null },
    }));
  const plain = await start({ rows: rows(249), trials: 20 });
  assert.equal(
    plain.ok ? null : plain.message,
    "The run has 5020 trials: 251 rows × 20 trials. A run has at most 5000. Use fewer trials or fewer rows.",
  );
  const single = await start({ rows: rows(4999), trials: 1 });
  assert.equal(
    single.ok ? null : single.message,
    "The run has 5001 trials: 5001 rows × 1 trial. A run has at most 5000. Use fewer rows.",
  );
});

test("a refusal says when the matrix is the one of the eval", async () => {
  const { db, deps, start } = await setup();
  await seedEval(db, {
    name: "Saved",
    content: { sandboxName: "support-demo", scorers: [NO_REFUND], matrix: { depth: ["deep"] } },
  });
  const saved = await startEvalRun(
    SUBJECT,
    { mayCopyContent: true, eval: "Saved", startedBy: "user_1" },
    deps,
  );
  assert.match(saved.ok ? "" : saved.message, /^The matrix of the eval: .*depth must be a number/);
  const own = await start({ matrix: { depth: ["deep"] } });
  assert.match(own.ok ? "" : own.message, /^The matrix: .*depth must be a number/);
});

test("a scorer reference that the library does not have refuses the run", async () => {
  const { deps, start } = await setup();
  deps.library = fakeLibrary();
  const result = await start();
  assert.equal(result.ok ? null : result.reason, "invalid_scorers");
  assert.match(result.ok ? "" : result.message, /"Short answer".*not in the library/);
});

test("the baseline is pinned for each eval, and the suite pin stays for the runs from before", async () => {
  const { db, client, deps, cases, start } = await setup();
  const status = await seedEval(db, { name: "Status", content: { sandboxName: "support-demo" } });
  await cases.create({
    projectId: PROJECT_ID,
    evalId: status.id,
    name: "s",
    labels: [],
    content: content(),
    createdBy: "user_1",
  });
  const first = await start();
  const second = await start();
  const ofStatus = await startEvalRun(
    SUBJECT,
    { mayCopyContent: true, eval: "Status", startedBy: "user_1" },
    deps,
  );
  assert.ok(first.ok && second.ok && ofStatus.ok);
  await client.query("update eval_experiments set state = 'completed'");
  const baselines = createDrizzleBaselineStore(db);
  const baselineDeps = { baselines, experiments: deps.experiments, now: () => new Date() };
  const pinned = await pinBaseline(PROJECT_ID, first.experiment.id, "user_1", baselineDeps);
  assert.ok(pinned.ok);
  await pinBaseline(PROJECT_ID, ofStatus.experiment.id, "user_1", baselineDeps);
  assert.equal(
    (await baselines.get(PROJECT_ID, first.experiment.evalId))?.experimentId,
    first.experiment.id,
  );
  assert.equal((await baselines.get(PROJECT_ID, status.id))?.experimentId, ofStatus.experiment.id);
  assert.equal(await baselines.get(PROJECT_ID), null);
  const compared = await compareWithBaseline(PROJECT_ID, second.experiment.id, baselineDeps);
  assert.ok(compared.ok, compared.ok ? "" : compared.refusal.message);
  assert.equal(compared.baseline.experiment.id, first.experiment.id);
  // A new pin of the same eval replaces the pin before it.
  await pinBaseline(PROJECT_ID, second.experiment.id, "user_1", baselineDeps);
  assert.equal((await baselines.get(PROJECT_ID, status.id))?.experimentId, ofStatus.experiment.id);
  assert.equal(
    (await baselines.get(PROJECT_ID, first.experiment.evalId))?.experimentId,
    second.experiment.id,
  );
});

test("a start of each eval makes one run for each eval, and a version of another sandbox does not apply", async () => {
  const { db, deps, cases } = await setup();
  const billing = await seedEval(db, { name: "Billing", content: { sandboxName: "billing" } });
  await cases.create({
    projectId: PROJECT_ID,
    evalId: billing.id,
    name: "b",
    labels: [],
    content: content(),
    createdBy: "user_1",
  });
  await seedEval(db, { name: "No gate", content: { scorers: [] } });
  const result = await startEachEvalRun(
    SUBJECT,
    {
      mayCopyContent: true,
      startedBy: "user_1",
      changes: { sandboxVersion: OLDER.id, params: { model: "m" } },
    },
    deps,
  );
  assert.ok(result.ok, result.ok ? "" : result.message);
  const [refunds, ofBilling, noGate] = result.runs;
  assert.ok(refunds?.ok && ofBilling?.ok);
  assert.equal(refunds.experiment.sandboxVersionId, OLDER.id);
  assert.equal(refunds.note, null);
  assert.equal(ofBilling.experiment.sandboxVersionId, OTHER.id);
  assert.match(ofBilling.note ?? "", /sandbox support-demo.*runs on billing/);
  assert.deepEqual(ofBilling.experiment.params, { model: "m" });
  // A refusal of one eval does not stop the others.
  assert.equal(noGate?.ok, false);
  assert.equal(noGate && !noGate.ok && noGate.reason, "invalid_scorers");
  const named = await startEachEvalRun(
    SUBJECT,
    { mayCopyContent: true, evals: ["Billing"], startedBy: "user_1" },
    deps,
  );
  assert.deepEqual(named.ok && named.runs.map(({ eval: one }) => one), ["Billing"]);
  const unknown = await startEachEvalRun(
    SUBJECT,
    { mayCopyContent: true, evals: ["Nope"], startedBy: "u" },
    deps,
  );
  assert.equal(unknown.ok ? null : unknown.reason, "not_found");
});

test("a run on a query dataset needs a caller that may copy captured text, and a fixed dataset does not", async () => {
  const { client, deps, datasets, refunds } = await setup();
  const TURN = "a1111111-1111-4111-8111-111111111111";
  let read = 0;
  const traces = fakeTraceSource({
    lastTurns: async () => [TURN],
    loadTurn: async () => {
      read += 1;
      return { ask: "refund A1", messages: [], toolCalls: [], conversation: null };
    },
  });
  const run = (mayCopyContent: boolean) =>
    startEvalRun(
      SUBJECT,
      { eval: "Refunds", startedBy: "key:k1", mayCopyContent },
      { ...deps, traces },
    );
  // A fixed dataset holds its rows: no captured text is copied at the start.
  const fixed = await run(false);
  assert.ok(fixed.ok, fixed.ok ? "" : fixed.message);

  const query = await datasets.create({
    projectId: PROJECT_ID,
    name: "Last traces",
    description: null,
    query: datasetQuerySchema.parse({ kind: "last_traces", limit: 5 }),
    createdBy: "user_1",
  });
  if (query === "name_taken") throw new Error("taken");
  await client.query("update eval_definition_versions set dataset_id = $1 where eval_id = $2", [
    query.id,
    refunds.id,
  ]);
  const closed = await run(false);
  assert.equal(closed.ok ? null : closed.reason, "no_content_access");
  assert.equal(read, 0, "no turn is read for a caller that may not copy");
  const each = await startEachEvalRun(
    SUBJECT,
    { evals: ["Refunds"], startedBy: "key:k1", mayCopyContent: false },
    { ...deps, traces },
  );
  assert.ok(each.ok);
  const [part] = each.runs;
  assert.equal(part && !part.ok && part.reason, "no_content_access");
  const started = await client.query<{ n: number }>(
    "select count(*)::int as n from eval_experiments",
  );
  assert.equal(started.rows[0]?.n, 1, "only the run on the fixed dataset started");

  const open = await run(true);
  assert.ok(open.ok, open.ok ? "" : open.message);
  assert.equal(open.experiment.caseVersions.length, 1);
});

test("review fixes: a suite of two evals on one dataset is refused, an edit keeps the pin and the matrix, and runs of one eval pass the suite limit", async () => {
  const { db, client, deps, refunds, start } = await setup();
  const evals = createDrizzleEvalStore(db);
  // An edit that does not give the pinned version or the matrix keeps them.
  const version = refunds.versions[0];
  assert.ok(version);
  const pinned = await evals.update(
    PROJECT_ID,
    refunds.id,
    {
      name: "Refunds",
      taskId: null,
      content: {
        ...version,
        datasetId: null,
        sandboxVersionId: OLDER.id,
        matrix: { depth: [1, 2] },
      },
    },
    version.id,
    { userId: "u", now: new Date() },
  );
  assert.ok(typeof pinned !== "string");
  const { sandboxVersionId: _, matrix: __, ...rest } = pinned.versions[0] ?? version;
  const kept = await evals.update(
    PROJECT_ID,
    refunds.id,
    { name: "Refunds", taskId: null, content: { ...rest, datasetId: null, trials: 2 } },
    pinned.versions[0]?.id ?? "",
    { userId: "u", now: new Date() },
  );
  assert.ok(typeof kept !== "string");
  assert.deepEqual(
    [kept.versions[0]?.sandboxVersionId, kept.versions[0]?.matrix, kept.versions[0]?.trials],
    [OLDER.id, { depth: [1, 2] }, 2],
  );
  // Two evals that read one dataset cannot share a suite run: they would score the same trials.
  const other = await seedEval(db, { name: "Same rows", content: { sandboxName: "support-demo" } });
  await client.query("update eval_definition_versions set dataset_id = $1 where eval_id = $2", [
    datasetOf(refunds),
    other.id,
  ]);
  const suite = await startExperiment(
    SUBJECT,
    { mayCopyContent: true, sandboxVersion: "latest", params: {}, startedBy: "u" },
    deps,
  );
  assert.equal(suite.ok ? null : suite.reason, "shared_dataset");
  assert.match(suite.ok ? "" : suite.message, /"Refunds" and "Same rows" read the same dataset/);
  // More than the 10 running suite runs: each eval gets its run.
  for (let n = 0; n < 11; n++) {
    const run = await start({ matrix: {}, trials: 1 });
    assert.ok(run.ok, run.ok ? "" : run.message);
  }
});

test("a run with no ready version names the unset secrets of the failed newest version, else says to push", async () => {
  const { deps, start } = await setup();
  const failed = { ...NEWEST, status: "failed" as const };
  deps.sandboxes.listVersions = async () => [failed, OTHER];
  deps.sandboxes.missingSecrets = async (_, version) =>
    version.id === failed.id ? ["AI_GATEWAY_API_KEY", "FAL_KEY"] : [];
  const refused = await start();
  assert.deepEqual(refused.ok ? null : refused, {
    ok: false,
    reason: "not_ready",
    message:
      "No version of the sandbox support-demo is ready: its newest version failed, and these secrets are not set: AI_GATEWAY_API_KEY, FAL_KEY. Set them in the Secrets section of the sandbox, then push again.",
    sandbox: "support-demo",
    secrets: ["AI_GATEWAY_API_KEY", "FAL_KEY"],
  });
  // No version of the sandbox at all: push one.
  deps.sandboxes.listVersions = async () => [OTHER];
  const none = await start();
  assert.deepEqual(none.ok ? null : [none.reason, none.message], [
    "not_ready",
    "No version of the sandbox support-demo is ready. Push one first.",
  ]);
});

test("a run pins prompt versions for itself only, and each trial's sandbox run gets the pins", async () => {
  const { deps, start } = await setup();
  const pins = { support: "77777777-7777-4777-8777-777777777771" };
  const result = await start({ prompts: pins, trials: 1 });
  assert.ok(result.ok, result.ok ? "" : result.message);
  assert.deepEqual(result.experiment.changes, { prompts: pins, trials: 1 });
  const asked: Array<Record<string, string> | undefined> = [];
  const withRuns: ExperimentDeps = {
    ...deps,
    sandboxes: {
      ...deps.sandboxes,
      startRun: async (versionId, _input, options) => {
        asked.push(options.promptPins);
        return {
          ok: true,
          run: {
            id: crypto.randomUUID(),
            projectId: options.projectId,
            versionId,
            status: "running",
          },
        } as unknown as Awaited<ReturnType<ExperimentDeps["sandboxes"]["startRun"]>>;
      },
    },
  };
  await advanceExperiment(result.experiment, withRuns);
  assert.equal(asked.length, 2);
  for (const one of asked) assert.deepEqual(one, pins);
});
