import assert from "node:assert/strict";
import { test } from "node:test";
import { createInMemoryUsageLimits } from "@/lib/contracts/usage-limits.fake";
import type { SandboxVersionSummary } from "@/lib/views/sandboxes";
import { createDrizzleBuildStore } from "@/lib/views/sandboxes/adapters/drizzle-build-store";
import { createDrizzleRunStore } from "@/lib/views/sandboxes/adapters/drizzle-run-store";
import { createDrizzleSecretStore } from "@/lib/views/sandboxes/adapters/drizzle-secret-store";
import { createDrizzleVersionStore } from "@/lib/views/sandboxes/adapters/drizzle-version-store";
import { createDrizzleVmStore } from "@/lib/views/sandboxes/adapters/drizzle-vm-store";
import {
  ProviderAtCapacity,
  type SandboxProvider,
} from "@/lib/views/sandboxes/ports/sandbox-provider";
import { getRun, type RunDeps, startRun } from "@/lib/views/sandboxes/runs";
import { type AgentScript, scriptAgent } from "@/lib/views/sandboxes/tests/fake-agent";
import { createFakeProvider } from "@/lib/views/sandboxes/tests/fake-provider";
import { bundleInfo, COMMIT, IMAGE, tarGz } from "@/lib/views/sandboxes/tests/support";
import { createDrizzleCaseStore } from "../adapters/drizzle-case-store";
import { createDrizzleDatasetStore } from "../adapters/drizzle-dataset-store";
import { createDrizzleEvalStore } from "../adapters/drizzle-eval-store";
import { createDrizzleExperimentStore } from "../adapters/drizzle-experiment-store";
import { createDrizzleJudgeBudget } from "../adapters/drizzle-judge-budget";
import type { Experiment } from "../domain/experiment";
import {
  advanceExperiment,
  type ExperimentDeps,
  MAX_START_WAIT_MS,
  startExperiment,
} from "../experiments";
import {
  content,
  createEvalsDb,
  fakeLibrary,
  fakeTraceSource,
  inEval,
  ORGANIZATION_ID,
  PROJECT_ID,
  seedEval,
} from "./support";

/**
 * An eval trial through the real runs of Ratel sandboxes (a fake provider): the evals engine reads
 * the result of `getRun` as it did before warm VMs.
 */

const SUBJECT = { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID };

async function setup(agent: AgentScript = {}) {
  const { db } = await createEvalsDb();
  const versions = createDrizzleVersionStore(db);
  const created = await versions.create(
    {
      projectId: PROJECT_ID,
      apiKeyId: null,
      config: { name: "support-demo", input: { example: "hi" }, tools: { refund_order: {} } },
      image: IMAGE,
      git: { commit: COMMIT, dirty: false },
      bundle: bundleInfo(tarGz([{ name: "a", body: "x" }])),
    },
    async () => ({ ok: true }),
  );
  assert.ok(created.ok);
  const { version } = created;
  const builds = createDrizzleBuildStore(db);
  await versions.markUploaded(PROJECT_ID, version.id);
  await builds.claim(PROJECT_ID, version.id, new Date());
  const provider = createFakeProvider();
  provider.snapshots.set(`rv-${version.id}`, new Map());
  scriptAgent(provider, agent);
  const smoke = { ok: true as const, output: 1, durationMs: 1, logs: "" };
  const imageRef = `rv-${version.id}`;
  await builds.finish(version.id, { status: "ready", imageRef, smoke, log: "" }, new Date());

  const pending: Array<Promise<void>> = [];
  const runDeps = (more: Partial<RunDeps> = {}): RunDeps => ({
    runs: createDrizzleRunStore(db),
    vms: createDrizzleVmStore(db),
    versions,
    secrets: createDrizzleSecretStore(db),
    provider,
    limits: createInMemoryUsageLimits(),
    sealingKey: () => ({ ok: true, key: Buffer.alloc(32, 1) }),
    callbackUrl: () => "https://ratel.example",
    now: () => new Date(),
    background: (work) => {
      pending.push(work());
    },
    sleep: () => new Promise((resolve) => setImmediate(resolve)),
    ...more,
  });
  const summary: SandboxVersionSummary = {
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
  const refunds = await seedEval(db);
  const cases = inEval(createDrizzleCaseStore(db), refunds.id);
  const experiments = createDrizzleExperimentStore(db);
  const deps = (more: Partial<RunDeps> = {}): ExperimentDeps => ({
    cases,
    evals: createDrizzleEvalStore(db),
    experiments,
    datasets: createDrizzleDatasetStore(db),
    traces: fakeTraceSource(),
    library: fakeLibrary(),
    sandboxes: {
      enabled: async () => true,
      listVersions: async () => [summary],
      getVersion: async () => summary,
      startRun: (versionId, input, options) => startRun(versionId, input, options, runDeps(more)),
      getRun: (projectId, runId) => getRun(projectId, runId, runDeps(more)),
    },
    judge: {
      judge: { judgeFor: async () => null },
      limits: { dailyBudgetUsd: async () => 0 },
      budget: createDrizzleJudgeBudget(db),
      recordModelCall: () => {},
      now: () => new Date(),
    },
    now: () => new Date(clock),
  });
  let clock = Date.now();
  const settle = async () => {
    for (let work = pending.shift(); work; work = pending.shift()) await work;
  };
  /** An eval of `count` cases with one trial each, started. */
  const startEval = async (count: number, more: Partial<RunDeps> = {}) => {
    for (let index = 0; index < count; index += 1) {
      await cases.create({
        projectId: PROJECT_ID,
        name: `refund ${index}`,
        labels: [],
        content: content(),
        createdBy: "user_1",
      });
    }
    const started = await startExperiment(
      SUBJECT,
      {
        mayCopyContent: true,
        sandboxVersion: "latest",
        trialsPerCase: 1,
        params: {},
        startedBy: "user_1",
      },
      deps(more),
    );
    assert.ok(started.ok, JSON.stringify(started));
    return started.experiment;
  };
  /** Steps of the drain until the experiment closes. */
  const runToEnd = async (experiment: Experiment, more: Partial<RunDeps> = {}) => {
    for (let step = 0; step < 50; step += 1) {
      const { closed } = await advanceExperiment(experiment, deps(more));
      if (closed) return experiments.trials(experiment.id);
      await settle();
    }
    throw new Error("the experiment did not close");
  };
  /** One trial of one case, to its end. */
  const trial = async (more: Partial<RunDeps> = {}) => {
    const made = await cases.create({
      projectId: PROJECT_ID,
      name: "refund",
      labels: [],
      content: content(),
      createdBy: "user_1",
    });
    assert.ok(made.versions[0]);
    const started = await startExperiment(
      SUBJECT,
      {
        mayCopyContent: true,
        sandboxVersion: "latest",
        trialsPerCase: 1,
        params: {},
        startedBy: "user_1",
      },
      deps(more),
    );
    assert.ok(started.ok, JSON.stringify(started));
    assert.equal((await advanceExperiment(started.experiment, deps(more))).started, 1);
    for (let work = pending.shift(); work; work = pending.shift()) await work;
    assert.equal((await advanceExperiment(started.experiment, deps(more))).finished, 1);
    const [one] = await experiments.trials(started.experiment.id);
    assert.ok(one);
    return one;
  };
  return {
    trial,
    startEval,
    runToEnd,
    settle,
    provider,
    experiments,
    deps,
    wait: (ms: number) => {
      clock += ms;
    },
  };
}

test("an eval trial through a sandbox run passes, and a refund that the case forbids fails it", async () => {
  const passed = await setup();
  const ok = await passed.trial();
  assert.equal(ok.result, "pass", ok.reason ?? "");
  assert.match(ok.traceId ?? "", /^[0-9a-f]{32}$/);

  const refund = {
    output: "refunded",
    toolCalls: [{ name: "refund_order", args: { id: "A200" }, mode: "simulated", result: true }],
  };
  const failed = await setup({ answer: { status: 200, body: JSON.stringify(refund) } });
  const bad = await failed.trial();
  assert.equal(bad.result, "fail");
});

test("a failure of the infrastructure gives an invalid trial, not a failed one", async () => {
  const t = await setup();
  const broken = createFakeProvider();
  const provider: SandboxProvider = {
    ...broken,
    startVm: async () => {
      throw new ProviderAtCapacity();
    },
  };
  const trial = await t.trial({ provider });
  assert.equal(trial.result, "invalid");
  assert.match(trial.reason ?? "", /infra_error/);
});

test("an agent that does not answer in time gives an invalid trial", async () => {
  const t = await setup({ answer: { curlExit: 28 } });
  const trial = await t.trial();
  assert.equal(trial.result, "invalid");
  assert.match(trial.reason ?? "", /timed_out/);
});

test("a 10-case eval runs all its trials on one VM", async () => {
  const t = await setup();
  const experiment = await t.startEval(10);
  const trials = await t.runToEnd(experiment);
  assert.equal(trials.length, 10);
  assert.deepEqual(
    trials.map(({ result }) => result),
    Array(10).fill("pass"),
  );
  assert.equal(t.provider.starts.length, 1, "one VM start for the run");
});

test("a VM start refused by the budget of a minute puts the trial back, and it runs later", async () => {
  const t = await setup();
  const experiment = await t.startEval(1);
  const minute = { limits: createInMemoryUsageLimits({ sandbox_account_vm_starts_per_minute: 0 }) };
  assert.equal((await advanceExperiment(experiment, t.deps(minute))).started, 1);
  const [waiting] = await t.experiments.trials(experiment.id);
  assert.equal(waiting?.state, "pending", "not invalid");
  assert.ok(waiting?.startWaitingSince);
  t.wait(60_000);
  const [trial] = await t.runToEnd(experiment);
  assert.equal(trial?.result, "pass");
});

test("a trial that the budgets of a minute and an hour hold past the longest wait is invalid with the limit name", async () => {
  const t = await setup();
  const experiment = await t.startEval(1);
  const hour = { limits: createInMemoryUsageLimits({ sandbox_account_vm_starts_per_hour: 0 }) };
  await advanceExperiment(experiment, t.deps(hour));
  t.wait(MAX_START_WAIT_MS + 1);
  const [trial] = await t.runToEnd(experiment, hour);
  assert.equal(trial?.result, "invalid");
  assert.match(trial?.reason ?? "", /sandbox_account_vm_starts_per_hour/);
});

test("a VM start refused by a daily budget makes the trial invalid at once, with the limit name", async () => {
  const t = await setup();
  const experiment = await t.startEval(1);
  const day = { limits: createInMemoryUsageLimits({ sandbox_org_vm_starts_per_day: 0 }) };
  const [trial] = await t.runToEnd(experiment, day);
  assert.equal(trial?.result, "invalid");
  assert.match(trial?.reason ?? "", /sandbox_org_vm_starts_per_day/);
});
