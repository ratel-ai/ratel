import assert from "node:assert/strict";
import { test } from "node:test";
import type { EvalJudge } from "@/lib/contracts/eval-judge";
import { createInMemoryUsageLimits } from "@/lib/contracts/usage-limits.fake";
import { SWEEP_EVERY_MS, startWorker } from "@/lib/jobs/worker";
import { apiKeyPolicy } from "@/lib/platform/api-keys/policy";
import type { SandboxVersionSummary } from "@/lib/views/sandboxes";
import { createDrizzleBuildStore } from "@/lib/views/sandboxes/adapters/drizzle-build-store";
import { createDrizzleRunStore } from "@/lib/views/sandboxes/adapters/drizzle-run-store";
import { createDrizzleSecretStore } from "@/lib/views/sandboxes/adapters/drizzle-secret-store";
import { createDrizzleVersionStore } from "@/lib/views/sandboxes/adapters/drizzle-version-store";
import { createDrizzleVmStore } from "@/lib/views/sandboxes/adapters/drizzle-vm-store";
import {
  ProviderRefused,
  ProviderUnavailable,
  type SandboxProvider,
} from "@/lib/views/sandboxes/ports/sandbox-provider";
import { getRun, type RunDeps, startRun } from "@/lib/views/sandboxes/runs";
import { sandboxRuns } from "@/lib/views/sandboxes/schema";
import { type AgentScript, scriptAgent } from "@/lib/views/sandboxes/tests/fake-agent";
import { createFakeProvider } from "@/lib/views/sandboxes/tests/fake-provider";
import { bundleInfo, COMMIT, IMAGE, tarGz } from "@/lib/views/sandboxes/tests/support";
import { createDrizzleCaseStore } from "../adapters/drizzle-case-store";
import { createDrizzleDatasetStore } from "../adapters/drizzle-dataset-store";
import { createDrizzleEvalStore } from "../adapters/drizzle-eval-store";
import { createDrizzleExperimentStore } from "../adapters/drizzle-experiment-store";
import { createDrizzleJudgeBudget } from "../adapters/drizzle-judge-budget";
import type { CaseContent } from "../domain/case";
import { countTrials, type Experiment } from "../domain/experiment";
import {
  advanceExperiment,
  type ExperimentDeps,
  MAX_START_WAIT_MS,
  startExperiment,
} from "../experiments";
import { handleStartByKey } from "../experiments-api";
import { createEvalsRegistration } from "../register";
import {
  content,
  createEvalsDb,
  fakeLibrary,
  fakeTraceSource,
  inEval,
  NO_REFUND,
  ORGANIZATION_ID,
  PROJECT_ID,
  seedEval,
} from "./support";

/**
 * An eval trial through the real runs of Ratel sandboxes (a fake provider): the evals engine reads
 * the result of `getRun` as it did before warm VMs.
 */

const SUBJECT = { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID };

/** An advisory judge that counts its yes or no questions: one for each scoring of a trial. */
function countingJudge() {
  const asked = { count: 0 };
  const judge: EvalJudge = {
    provider: "openai",
    model: "m",
    payer: "ratel",
    usdPerInputToken: 0.000001,
    ask: async ({ options }) => {
      if (options.some(({ id }) => id === "yes")) asked.count += 1;
      return { answer: { choice: options[0]?.id ?? "", confidence: 0.9 }, inputTokens: 1 };
    },
  };
  return { asked, judge };
}

async function setup(agent: AgentScript = {}, judge: EvalJudge | null = null) {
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
  const agentRuns = scriptAgent(provider, agent);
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
  const polite = {
    id: "polite",
    name: "Polite",
    gating: false,
    definition: {
      kind: "judge" as const,
      config: { prompt: "Polite?", output: "boolean" as const },
    },
  };
  const refunds = await seedEval(db, {
    content: { scorers: judge ? [NO_REFUND, polite] : [NO_REFUND] },
  });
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
      judge: { judgeFor: async () => judge },
      limits: { dailyBudgetUsd: async () => (judge ? 100 : 0) },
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
  const addCases = async (count: number, over: Partial<CaseContent> = {}, evalId = refunds.id) => {
    for (let index = 0; index < count; index += 1) {
      await cases.create({
        projectId: PROJECT_ID,
        evalId,
        name: `refund ${index}`,
        labels: [],
        content: content(over),
        createdBy: "user_1",
      });
    }
  };
  /** A run of the evals after `count` more cases, with one trial each. */
  const startEval = async (count: number, more: Partial<RunDeps> = {}, evals?: string[]) => {
    await addCases(count);
    const started = await startExperiment(
      SUBJECT,
      {
        mayCopyContent: true,
        sandboxVersion: "latest",
        trialsPerCase: 1,
        params: {},
        startedBy: "user_1",
        ...(evals ? { evals } : {}),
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
    db,
    agentRuns,
    trial,
    addCases,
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

/**
 * Worker processes on one clock that no test waits for: when each loop sleeps and no sandbox run is
 * in flight, the time goes to the next loop that wakes up. The sweep runs the drain steps, as the
 * cron tick does. `ended` gives the time that the eval `runs` took, or null after an hour.
 */
function workerProcesses(
  count: number,
  t: Awaited<ReturnType<typeof setup>>,
  outage: Outage | null = null,
  { runsPerProject = 1, runs = 1 }: { runsPerProject?: number; runs?: number } = {},
) {
  // Not before the clock of the evals: a deadline of a step is a time of this one.
  const start = Date.now();
  let now = start;
  let stopped = false;
  let inFlight = 0;
  let sleepers: Array<{ at: number; wake: () => void }> = [];
  let open = runs;
  let end: (at: number | null) => void = () => {};
  const ended = new Promise<number | null>((resolve) => {
    end = resolve;
  });
  let downSince: number | null = null;
  const down = () => outage !== null && downSince !== null && now - downSince < outage.ms;
  const provider = withOutage(t.provider, down);
  const at = () => new Date(now);
  const background = (work: () => Promise<void>) => {
    inFlight += 1;
    void work().finally(() => {
      inFlight -= 1;
      wakeNext();
    });
  };
  const processes = Array.from({ length: count }, () =>
    createEvalsRegistration({
      experiments: () => ({
        ...t.deps({ background, provider, now: at }),
        now: at,
        runsPerProject,
      }),
      enabled: async () => true,
      offForAll: () => false,
      runsPerProject: () => runsPerProject,
      advance: async (experiment, deps, deadline) => {
        const step = await advanceExperiment(experiment, deps ?? t.deps(), deadline);
        if (step.closed) open -= 1;
        if (step.closed && open === 0) end(now - start);
        return step;
      },
      now: () => now,
    }),
  );
  const lanesOf = processes.map((one) => one.workerLanes?.() ?? []);
  const loops = lanesOf.flat().reduce((sum, { concurrency }) => sum + concurrency, count);
  const wakeNext = () => {
    if (!stopped && (sleepers.length < loops || inFlight > 0)) return;
    now = Math.max(now, Math.min(...sleepers.map(({ at }) => at)));
    if (now - start > 60 * SWEEP_EVERY_MS) end(null);
    // It starts between two runs, so no agent has a request then.
    if (outage && t.agentRuns.requests.length >= outage.afterRuns) downSince ??= now;
    const due = sleepers.filter(({ at }) => stopped || at <= now);
    sleepers = sleepers.filter((one) => !due.includes(one));
    for (const { wake } of due) wake();
  };
  const handles = processes.map((one, index) =>
    startWorker({
      extraLanes: lanesOf[index] ?? [],
      drain: async () => ({ done: 0, failed: 0 }),
      sweep: async () => {
        for (const step of one.drainSteps ?? []) await step.run();
      },
      now: () => now,
      sleep: (ms) =>
        new Promise((resolve) => {
          sleepers.push({ at: now + ms, wake: resolve });
          wakeNext();
        }),
    }),
  );
  return {
    ended,
    stop: async () => {
      stopped = true;
      const all = Promise.all(handles.map((handle) => handle.stop()));
      if (sleepers.length > 0) wakeNext();
      await all;
    },
  };
}

/** The provider answers no call for `ms`, from the time that `afterRuns` agents got a request. */
type Outage = { afterRuns: number; ms: number };

function withOutage(provider: SandboxProvider, down: () => boolean): SandboxProvider {
  const orDown =
    <Args extends unknown[], Result>(call: (...args: Args) => Promise<Result>) =>
    async (...args: Args) => {
      if (down()) throw new ProviderUnavailable();
      return call(...args);
    };
  return {
    ...provider,
    startVm: orDown(provider.startVm),
    exec: orDown(provider.exec),
    writeFile: orDown(provider.writeFile),
    deleteVm: orDown(provider.deleteVm),
  };
}

/** Starts a run of `cases` through the API, then only the worker processes move it. */
async function runByApi(cases: number, processes: number, outage: Outage | null = null) {
  const { asked, judge } = countingJudge();
  const t = await setup({}, judge);
  await t.addCases(cases);
  const response = await handleStartByKey(
    new Request("http://x", {
      method: "POST",
      body: JSON.stringify({ sandboxVersion: "latest", trials: 1 }),
    }),
    {
      experiments: () => t.deps(),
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
    },
  );
  const { experimentId } = await response.json();
  assert.equal(response.status, 201);
  const workers = workerProcesses(processes, t, outage);
  const tookMs = await workers.ended;
  await workers.stop();
  assert.ok(tookMs !== null, "the run closed");
  const trials = await t.experiments.trials(experimentId);
  return { t, trials, tookMs, asked };
}

test("a run started through the API ends in seconds with nobody watching, though its VM takes 4 trials at a time", async () => {
  const { trials, tookMs } = await runByApi(24, 1);
  assert.deepEqual(new Set(trials.map(({ result }) => result)), new Set(["pass"]));
  assert.ok(tookMs < SWEEP_EVERY_MS, `24 trials took ${tookMs / 1000} s of the worker's clock`);
});

// The test database has one connection, so the claims of the processes never overlap in it. The
// order of their steps does mix.
test("three worker processes start each trial one time and score it one time", async () => {
  const { t, trials, asked } = await runByApi(24, 3);
  assert.deepEqual(new Set(trials.map(({ result }) => result)), new Set(["pass"]));
  const runs = await t.db.select({ requestedBy: sandboxRuns.requestedBy }).from(sandboxRuns);
  assert.equal(runs.length, 24, "one sandbox run for each trial");
  assert.equal(new Set(runs.map((run: { requestedBy: string }) => run.requestedBy)).size, 24);
  assert.equal(asked.count, 24, "one judge call for each trial");
});

test("the runs of a check with several evals go on at once: each trial one time, on no more VMs than the limit", async () => {
  const check = async (runsPerProject: number) => {
    const { asked, judge } = countingJudge();
    const t = await setup({}, judge);
    const runs: Experiment[] = [];
    await t.addCases(8);
    for (let index = 0; index < 5; index += 1) runs.push(await t.startEval(0));
    const workers = workerProcesses(2, t, null, { runsPerProject, runs: runs.length });
    assert.ok((await workers.ended) !== null, "the runs closed");
    await workers.stop();
    const trials = (await Promise.all(runs.map(({ id }) => t.experiments.trials(id)))).flat();
    assert.deepEqual(countTrials(trials), { pass: 40, fail: 0, invalid: 0, open: 0 });
    const started = await t.db.select({ by: sandboxRuns.requestedBy }).from(sandboxRuns);
    assert.equal(started.length, 40, "one sandbox run for each trial");
    assert.equal(new Set(started.map(({ by }: { by: string }) => by)).size, 40);
    assert.equal(asked.count, 40, "one scoring of each trial");
    return t.provider.starts.length;
  };
  assert.equal(await check(1), 1);
  assert.ok((await check(3)) <= 3);
});

test("a version gets one VM for each of its open runs, up to the limit", async () => {
  for (const [runs, vms] of [
    [1, 1],
    [2, 2],
    [5, 3],
  ] as const) {
    const t = await setup({ answer: "hang" });
    await t.addCases(6);
    const deps = { ...t.deps(), runsPerProject: 3 };
    const open: Experiment[] = [];
    for (let index = 0; index < runs; index += 1) open.push(await t.startEval(0));
    for (let round = 0; round < 2; round += 1) {
      for (const experiment of open) await advanceExperiment(experiment, deps);
    }
    assert.equal(t.provider.starts.length, vms, `${runs} runs`);
  }
});

test("a run whose trials do not end leaves places to the other runs of its project", async () => {
  const t = await setup({
    answer: (request) =>
      JSON.stringify(request).includes("never ends")
        ? "hang"
        : { status: 200, body: '{"output":"No."}' },
  });
  await t.addCases(8, { input: { message: "never ends" } });
  const held = await t.startEval(0, {}, ["Refunds"]);
  const { id } = await seedEval(t.db, { name: "Quick" });
  await t.addCases(4, {}, id);
  const quick = await t.startEval(0, {}, ["Quick"]);
  const deps = { ...t.deps(), runsPerProject: 2 };
  assert.equal((await advanceExperiment(held, deps)).started, 4, "the places of one VM");
  for (let step = 0; step < 5; step += 1) {
    await advanceExperiment(quick, deps);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const ended = await t.experiments.trials(quick.id);
  assert.deepEqual(new Set(ended.map(({ result }) => result)), new Set(["pass"]));
  assert.equal(t.provider.starts.length, 2);
  assert.ok(
    (await advanceExperiment(held, deps)).started > 0,
    "no run waits: it takes the free VM",
  );
});

test("an outage of the VM provider of one minute in the middle of a run delays the run and ends no trial", async () => {
  const { t, trials, tookMs } = await runByApi(24, 1, { afterRuns: 8, ms: 60_000 });
  assert.deepEqual(
    countTrials(trials),
    { pass: 24, fail: 0, invalid: 0, open: 0 },
    trials.find(({ result }) => result === "invalid")?.reason ?? "",
  );
  assert.equal(t.agentRuns.requests.length, 24, "no agent got its request two times");
  assert.ok(tookMs > 60_000 && tookMs < 4 * 60_000, `it took ${tookMs / 1000} s`);
});

test("a service that refuses the account ends the run soon, with its reason", async () => {
  const t = await setup();
  const provider: SandboxProvider = {
    ...t.provider,
    startVm: async () => {
      throw new ProviderRefused("x", 402);
    },
  };
  const now = () => t.deps().now();
  const experiment = await t.startEval(40);
  const from = now().getTime();
  let closed = false;
  for (let step = 0; step < 24 && !closed; step += 1) {
    ({ closed } = await advanceExperiment(experiment, t.deps({ provider, now })));
    await t.settle();
    t.wait(5_000);
  }
  assert.ok(closed && now().getTime() - from <= 60_000, "in a minute");
  const trials = await t.experiments.trials(experiment.id);
  assert.equal(countTrials(trials).invalid, 40);
  assert.match(trials.at(-1)?.reason ?? "", /the sandbox account is not active/);
});

test("a trial whose agent may have run is not started again", async () => {
  const t = await setup();
  const provider: SandboxProvider = {
    ...t.provider,
    exec: async (vmRef, request) => {
      if (request.command.includes("/ratel/run")) {
        await t.provider.exec(vmRef, request);
        throw new ProviderUnavailable();
      }
      return t.provider.exec(vmRef, request);
    },
  };
  const trial = await t.trial({ provider });
  assert.equal(trial.result, "invalid");
  assert.match(trial.reason ?? "", /infra_error/);
  assert.equal(t.agentRuns.requests.length, 1);
});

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
