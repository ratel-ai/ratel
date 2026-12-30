import assert from "node:assert/strict";
import { test } from "node:test";
import { createInMemoryUsageLimits } from "@/lib/contracts/usage-limits.fake";
import { createDrizzleCaseStore } from "@/lib/views/evals/adapters/drizzle-case-store";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { createDrizzleEvalStore } from "@/lib/views/evals/adapters/drizzle-eval-store";
import { createDrizzleExperimentStore } from "@/lib/views/evals/adapters/drizzle-experiment-store";
import { createDrizzleJudgeBudget } from "@/lib/views/evals/adapters/drizzle-judge-budget";
import { advanceExperiment, type ExperimentDeps } from "@/lib/views/evals/experiments";
import {
  content,
  createEvalsDb,
  fakeLibrary,
  fakeTraceSource,
  ORGANIZATION_ID,
  PROJECT_ID,
  seedEval,
} from "@/lib/views/evals/tests/support";
import type { SandboxVersionSummary } from "@/lib/views/sandboxes";
import { createDrizzleBuildStore } from "@/lib/views/sandboxes/adapters/drizzle-build-store";
import { createDrizzleRunStore } from "@/lib/views/sandboxes/adapters/drizzle-run-store";
import { createDrizzleSecretStore } from "@/lib/views/sandboxes/adapters/drizzle-secret-store";
import { createDrizzleVersionStore } from "@/lib/views/sandboxes/adapters/drizzle-version-store";
import { createDrizzleVmStore } from "@/lib/views/sandboxes/adapters/drizzle-vm-store";
import { MAX_PLACES } from "@/lib/views/sandboxes/domain/places";
import { getRun, type RunDeps, startRun } from "@/lib/views/sandboxes/runs";
import { scriptAgent } from "@/lib/views/sandboxes/tests/fake-agent";
import { createFakeProvider } from "@/lib/views/sandboxes/tests/fake-provider";
import { bundleInfo, IMAGE, tarGz } from "@/lib/views/sandboxes/tests/support";
import type { EvalRuns } from "./check";
import { evalRuns } from "./evals";

/**
 * The VM starts of a pull request check, end to end: the eval runs of the check (`evalRuns`) on
 * the real eval core and the real sandbox runs, with a fake provider that counts the starts. A
 * check runs a 10-case eval before and after the change.
 */

const CASES = 10;

async function setup() {
  const { db } = await createEvalsDb();
  const versions = createDrizzleVersionStore(db);
  const builds = createDrizzleBuildStore(db);
  const provider = createFakeProvider();
  scriptAgent(provider, {});
  /** A ready version of the sandbox, as `ratel push` of a commit makes it. */
  const readyVersion = async (commit: string): Promise<SandboxVersionSummary> => {
    const created = await versions.create(
      {
        projectId: PROJECT_ID,
        apiKeyId: null,
        config: { name: "support-demo", input: { example: "hi" }, tools: { refund_order: {} } },
        image: IMAGE,
        git: { commit, dirty: false },
        bundle: bundleInfo(tarGz([{ name: "a", body: commit }])),
      },
      async () => ({ ok: true }),
    );
    assert.ok(created.ok);
    const { version } = created;
    await versions.markUploaded(PROJECT_ID, version.id);
    await builds.claim(PROJECT_ID, version.id, new Date());
    const imageRef = `rv-${version.id}`;
    provider.snapshots.set(imageRef, new Map());
    const smoke = { ok: true as const, output: 1, durationMs: 1, logs: "" };
    await builds.finish(version.id, { status: "ready", imageRef, smoke, log: "" }, new Date());
    return {
      id: version.id,
      projectId: PROJECT_ID,
      sandboxId: version.sandboxId,
      name: version.name,
      git: version.git,
      status: "ready",
      createdAt: version.createdAt,
      tools: [{ name: "refund_order", sideEffect: true }],
      params: [],
    };
  };
  const pending: Array<Promise<void>> = [];
  const runDeps: RunDeps = {
    runs: createDrizzleRunStore(db),
    vms: createDrizzleVmStore(db),
    versions,
    secrets: createDrizzleSecretStore(db),
    provider,
    limits: createInMemoryUsageLimits(),
    runsPerVm: MAX_PLACES,
    sealingKey: () => ({ ok: true, key: Buffer.alloc(32, 1) }),
    callbackUrl: () => "https://ratel.example",
    now: () => new Date(),
    background: (work) => {
      pending.push(work());
    },
    sleep: () => new Promise((resolve) => setImmediate(resolve)),
  };
  const known: SandboxVersionSummary[] = [];
  const refunds = await seedEval(db, { content: { trials: 1 } });
  const cases = createDrizzleCaseStore(db);
  for (let index = 0; index < CASES; index += 1) {
    await cases.create({
      projectId: PROJECT_ID,
      evalId: refunds.id,
      name: `case ${index}`,
      labels: [],
      content: content(),
      createdBy: "user_1",
    });
  }
  const experiments = createDrizzleExperimentStore(db);
  const deps: ExperimentDeps = {
    cases,
    evals: createDrizzleEvalStore(db),
    experiments,
    datasets: createDrizzleDatasetStore(db),
    traces: fakeTraceSource(),
    library: fakeLibrary(),
    sandboxes: {
      places: async () => 4,
      enabled: async () => true,
      listVersions: async () => [...known].reverse(),
      getVersion: async (_, id) => known.find((one) => one.id === id) ?? null,
      startRun: (versionId, input, options) => startRun(versionId, input, options, runDeps),
      getRun: (projectId, runId) => getRun(projectId, runId, runDeps),
    },
    judge: {
      judge: { judgeFor: async () => null },
      limits: { dailyBudgetUsd: async () => 0 },
      budget: createDrizzleJudgeBudget(db),
      recordModelCall: () => {},
      now: () => new Date(),
    },
    now: () => new Date(),
  };
  const runs: EvalRuns = evalRuns(deps, {
    organizationOf: async () => ORGANIZATION_ID,
    mayCopyContent: async () => true,
  });
  /** The drain steps until each run ends. */
  const runToEnd = async (experimentIds: string[]) => {
    for (let step = 0; step < 50; step += 1) {
      const open = [];
      for (const id of experimentIds) {
        const experiment = await experiments.get(PROJECT_ID, id);
        assert.ok(experiment);
        if (experiment.state === "running") open.push(experiment);
      }
      if (open.length === 0) return;
      // The drain step moves the running runs of the project one after the other.
      for (const experiment of open) await advanceExperiment(experiment, deps);
      for (let work = pending.shift(); work; work = pending.shift()) await work;
    }
    throw new Error("the runs did not end");
  };
  /**
   * The runs of one check, as `check.ts` starts them: the before run is reused when the before
   * version has a valid one, else it starts with the after run.
   */
  const check = async (before: string, after: string) => {
    const startsBefore = provider.starts.length;
    const reused = await runs.finished(PROJECT_ID, refunds.id, before);
    const started = await Promise.all([
      reused ? Promise.resolve([]) : runs.start(PROJECT_ID, [refunds.id], before, "(before)"),
      runs.start(PROJECT_ID, [refunds.id], after, "(after)"),
    ]);
    const ids = started.flat().map((one) => {
      assert.ok(one.experimentId, one.error ?? "");
      return one.experimentId;
    });
    await runToEnd(ids);
    for (const id of ids) {
      const trials = await experiments.trials(id);
      assert.equal(trials.length, CASES);
      assert.ok(trials.every((trial) => trial.result === "pass"));
    }
    return { reused: reused !== null, vmStarts: provider.starts.length - startsBefore };
  };
  const version = async (commit: string) => {
    const made = await readyVersion(commit);
    known.push(made);
    return made.id;
  };
  return { check, version, provider };
}

test("a PR check of a 10-case eval starts one VM for each version, and none for a reused before", async () => {
  const t = await setup();
  const base = await t.version("b".repeat(40));
  const head = await t.version("a".repeat(40));
  const first = await t.check(base, head);
  assert.deepEqual(first, { reused: false, vmStarts: 2 });

  // A new commit of the pull request: the before run is reused, only the after version starts.
  const next = await t.version("c".repeat(40));
  const second = await t.check(base, next);
  assert.deepEqual(second, { reused: true, vmStarts: 1 });
  console.log(
    `VM starts: first check ${first.vmStarts} (before + after), second check ${second.vmStarts} (before reused)`,
  );
});
