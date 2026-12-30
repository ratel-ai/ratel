/**
 * The eval runs of one project at the same time: how long a check with several evals takes, and what
 * it costs. The worker lane, the stores and the sandbox runs are the real ones, on a real Postgres.
 * The VMs are fake: a VM takes `--vm-start-ms` to start, and a trial takes `--trial-ms` in it.
 *
 *   DATABASE_URL=postgres://postgres@localhost:55432/ratel \
 *     pnpm --filter @ratel/platform load-test:eval-runs --limit 1
 *
 *   --limit <n>        `EVAL_RUNS_PER_PROJECT`: the runs of the project that go on at once (default: the setting)
 *   --evals <n>        the evals of the check, one run each (default 6)
 *   --trials <n>       the trials of the check, over all runs (default 1540)
 *   --trial-ms <n>     the time of a trial in its VM, half to one and a half of it (default 5000)
 *   --slow-ms <n>      the time of each trial of the first eval, when it is another one
 *   --judge-ms <n>     the time of the judge of a trial (default 1000)
 *   --vm-start-ms <n>  the time of a VM start (default 15000)
 *   --processes <n>    worker processes, each with its own pool (default 2)
 *   --instances <n>    `sandbox_concurrent_instances` of the project (default 50)
 *   --vm-starts <n>    `sandbox_vm_starts_per_day` of the project (default 500)
 *   --speed <n>        the clock goes this many times faster than the time (default 5)
 *
 * It migrates nothing (`pnpm migrate` first), adds a project of its own on each call, and refuses a
 * database that is not on this machine. The last line is the result as JSON.
 */
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { count, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const { values: args } = parseArgs({
  options: {
    limit: { type: "string" },
    evals: { type: "string", default: "6" },
    trials: { type: "string", default: "1540" },
    "trial-ms": { type: "string", default: "5000" },
    "slow-ms": { type: "string" },
    "judge-ms": { type: "string", default: "1000" },
    "vm-start-ms": { type: "string", default: "15000" },
    processes: { type: "string", default: "2" },
    instances: { type: "string", default: "50" },
    "vm-starts": { type: "string", default: "500" },
    speed: { type: "string", default: "5" },
  },
});
if (args.limit !== undefined) process.env.EVAL_RUNS_PER_PROJECT = args.limit;
process.env.LOG_LEVEL ??= "error";
const EVALS = Number(args.evals);
const TRIALS = Number(args.trials);
const TRIAL_MS = Number(args["trial-ms"]);
const SLOW_MS = Number(args["slow-ms"] ?? TRIAL_MS);
const JUDGE_MS = Number(args["judge-ms"]);
const VM_START_MS = Number(args["vm-start-ms"]);
const SPEED = Number(args.speed);

const { getConfig } = await import("@/config");
const { assertLocalDatabase } = await import("@/lib/console/seed/local-database");
const { createInMemoryUsageLimits } = await import("@/lib/contracts/usage-limits.fake");
const { startWorker } = await import("@/lib/jobs/worker");
const { poolConfig } = await import("@/lib/platform/db/pool");
const schema = await import("@/lib/platform/db/tables");
const { createDrizzleBuildStore } = await import("@/lib/views/sandboxes/adapters/drizzle-build-store");
const { createDrizzleRunStore } = await import("@/lib/views/sandboxes/adapters/drizzle-run-store");
const { createDrizzleSecretStore } = await import("@/lib/views/sandboxes/adapters/drizzle-secret-store");
const { createDrizzleVersionStore } = await import("@/lib/views/sandboxes/adapters/drizzle-version-store");
const { createDrizzleVmStore } = await import("@/lib/views/sandboxes/adapters/drizzle-vm-store");
const { getRun, startRun } = await import("@/lib/views/sandboxes/runs");
const { sandboxRuns, sandboxVms } = await import("@/lib/views/sandboxes/schema");
const { scriptAgent } = await import("@/lib/views/sandboxes/tests/fake-agent");
const { createFakeProvider } = await import("@/lib/views/sandboxes/tests/fake-provider");
const { bundleInfo, COMMIT, IMAGE, tarGz } = await import("@/lib/views/sandboxes/tests/support");
const { createDrizzleCaseStore } = await import("@/lib/views/evals/adapters/drizzle-case-store");
const { createDrizzleDatasetStore } = await import("@/lib/views/evals/adapters/drizzle-dataset-store");
const { createDrizzleEvalStore } = await import("@/lib/views/evals/adapters/drizzle-eval-store");
const { createDrizzleExperimentStore } = await import("@/lib/views/evals/adapters/drizzle-experiment-store");
const { createDrizzleJudgeBudget } = await import("@/lib/views/evals/adapters/drizzle-judge-budget");
const { startEvalRun } = await import("@/lib/views/evals/eval-runs");
const { advanceExperiment } = await import("@/lib/views/evals/experiments");
const { createEvalsRegistration } = await import("@/lib/views/evals/register");
const { content, evalContent, fakeLibrary, fakeTraceSource, NO_REFUND } = await import(
  "@/lib/views/evals/tests/support"
);
type Deps = import("@/lib/views/evals/experiments").ExperimentDeps;
type RunDeps = import("@/lib/views/sandboxes/runs").RunDeps;
type Summary = import("@/lib/views/sandboxes").SandboxVersionSummary;

assertLocalDatabase("run the load test of the eval runs");
const LIMIT = getConfig().sandboxes.evalRunsPerProject;
const url = getConfig().database.url ?? "";
const began = Date.now();
const now = () => began + (Date.now() - began) * SPEED;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms / SPEED));

const organizationId = randomUUID();
const projectId = randomUUID();
let queries = 0;
const openDb = () => {
  const pool = new Pool(poolConfig(url, false));
  const db = drizzle({ client: pool, schema, logger: { logQuery: () => (queries += 1) } });
  return { pool, db };
};

const main = openDb();
await main.db.execute(
  sql`insert into projects (id, organization_id, name, slug) values (${projectId}, ${organizationId}, 'Agent', 'agent')`,
);

// The fake VMs, with the time that each call takes.
const provider = createFakeProvider();
scriptAgent(provider);
const script = provider.onExec;
const inVm = new Map<string, number>();
const peak = { trials: 0, trialsPerVm: 0, vms: 0, judges: 0 };
let starting = 0;
provider.onExec = async (vm, request) => {
  if (request.command.includes("/ratel/run")) {
    inVm.set(vm.vmRef, (inVm.get(vm.vmRef) ?? 0) + 1);
    peak.trialsPerVm = Math.max(peak.trialsPerVm, inVm.get(vm.vmRef) ?? 0);
    peak.trials = Math.max(peak.trials, [...inVm.values()].reduce((sum, one) => sum + one, 0));
    const path = /@(\/tmp\/\S+request\.json)/.exec(request.command)?.[1] ?? "";
    const slow = vm.files.get(path)?.toString().includes("slow row");
    await sleep((slow ? SLOW_MS : TRIAL_MS) * (0.5 + Math.random()));
    inVm.set(vm.vmRef, (inVm.get(vm.vmRef) ?? 1) - 1);
  }
  return script(vm, request);
};
const startVm = provider.startVm.bind(provider);
provider.startVm = async (request) => {
  starting += 1;
  peak.vms = Math.max(peak.vms, provider.running.size + starting);
  await sleep(VM_START_MS);
  starting -= 1;
  return startVm(request);
};

// One sandbox with a ready version.
const versions = createDrizzleVersionStore(main.db as never);
const created = await versions.create(
  {
    projectId,
    apiKeyId: null,
    config: { name: "support-demo", input: { example: "hi" }, tools: { refund_order: {} } },
    image: IMAGE,
    git: { commit: COMMIT, dirty: false },
    bundle: bundleInfo(tarGz([{ name: "a", body: "x" }])),
  } as never,
  async () => ({ ok: true }),
);
if (!created.ok) throw new Error("no version");
const { version } = created;
const imageRef = `rv-${version.id}`;
provider.snapshots.set(imageRef, new Map());
await versions.markUploaded(projectId, version.id);
const builds = createDrizzleBuildStore(main.db as never);
await builds.claim(projectId, version.id, new Date());
const smoke = { ok: true as const, output: 1, durationMs: 1, logs: "" };
await builds.finish(version.id, { status: "ready", imageRef, smoke, log: "" }, new Date());
const summary: Summary = {
  id: version.id,
  projectId,
  sandboxId: version.sandboxId,
  name: version.name,
  git: version.git,
  status: "ready",
  createdAt: version.createdAt,
  tools: [{ name: "refund_order", sideEffect: true }],
  params: [],
};

const limits = createInMemoryUsageLimits({
  sandbox_concurrent_instances: Number(args.instances),
  sandbox_vm_starts_per_day: Number(args["vm-starts"]),
});
let judging = 0;
let judged = 0;
const depsOf = (db: typeof main.db): Deps => {
  const runDeps: RunDeps = {
    runs: createDrizzleRunStore(db as never),
    vms: createDrizzleVmStore(db as never),
    versions: createDrizzleVersionStore(db as never),
    secrets: createDrizzleSecretStore(db as never),
    provider,
    limits,
    sealingKey: () => ({ ok: true, key: Buffer.alloc(32, 1) }),
    callbackUrl: () => "https://ratel.example",
    now: () => new Date(now()),
    background: (work) => void work(),
    sleep,
  };
  return {
    cases: createDrizzleCaseStore(db as never),
    evals: createDrizzleEvalStore(db as never),
    experiments: createDrizzleExperimentStore(db as never),
    datasets: createDrizzleDatasetStore(db as never),
    traces: fakeTraceSource(),
    library: fakeLibrary(),
    sandboxes: {
      enabled: async () => true,
      listVersions: async () => [summary],
      getVersion: async () => summary,
      startRun: (versionId, input, options) => startRun(versionId, input, options, runDeps),
      getRun: (id, runId) => getRun(id, runId, runDeps),
    },
    judge: {
      judge: {
        judgeFor: async () => ({
          provider: "openai",
          model: "fake",
          payer: "ratel",
          usdPerInputToken: 0,
          ask: async ({ options }) => {
            if (options.some(({ id }) => id === "yes")) judged += 1;
            judging += 1;
            peak.judges = Math.max(peak.judges, judging);
            await sleep(JUDGE_MS);
            judging -= 1;
            return { answer: { choice: options[0]?.id ?? "", confidence: 0.9 }, inputTokens: 1 };
          },
        }),
      },
      limits: { dailyBudgetUsd: async () => 100 },
      budget: createDrizzleJudgeBudget(db as never),
      recordModelCall: () => {},
      now: () => new Date(now()),
    },
    now: () => new Date(now()),
    runsPerProject: LIMIT,
  };
};

// The check: a run of each eval.
const setupDeps = depsOf(main.db);
const polite = {
  id: "polite",
  name: "Polite",
  gating: false,
  definition: { kind: "judge" as const, config: { prompt: "Polite?", output: "boolean" as const } },
};
const names: string[] = [];
for (let index = 0; index < EVALS; index += 1) {
  const name = `eval ${index}`;
  names.push(name);
  const trials = Math.floor(TRIALS / EVALS) + (index < TRIALS % EVALS ? 1 : 0);
  const made = await createDrizzleEvalStore(main.db as never).create({
    projectId,
    name,
    taskId: null,
    content: evalContent({ trials: 1, scorers: [NO_REFUND, polite] }),
    createdBy: "load",
  });
  if (typeof made === "string") throw new Error(made);
  const cases = createDrizzleCaseStore(main.db as never);
  for (let row = 0; row < trials; row += 1) {
    await cases.create({
      evalId: made.id,
      projectId,
      name: `row ${row}`,
      labels: [],
      content: content({ input: { message: index === 0 ? "slow row" : "row" } }),
      createdBy: "load",
    });
  }
}
const startedAt = now();
const runIds: string[] = [];
for (const name of names) {
  const run = await startEvalRun(
    { projectId, organizationId },
    { eval: name, startedBy: "load", mayCopyContent: true },
    setupDeps,
  );
  if (!run.ok) throw new Error(run.message);
  runIds.push(run.experiment.id);
}

queries = 0;
const endedAfter = new Map<string, number>();
const { promise: allEnded, resolve: end } = Promise.withResolvers<void>();
const processes = Array.from({ length: Number(args.processes) }, () => {
  const { pool, db } = openDb();
  const deps = depsOf(db);
  const registration = createEvalsRegistration({
    experiments: () => deps,
    enabled: async (id) => id === projectId,
    offForAll: () => false,
    advance: async (experiment, _deps, deadline) => {
      const step = await advanceExperiment(experiment, deps, deadline);
      if (step.closed) {
        endedAfter.set(experiment.id, now() - startedAt);
        process.stderr.write(`  run ${endedAfter.size} of ${EVALS} ended after ${minutes(now() - startedAt)} min\n`);
        if (endedAfter.size === EVALS) end();
      }
      return step;
    },
    now,
    runsPerProject: () => LIMIT,
  });
  const worker = startWorker({
    analysis: true,
    extraLanes: registration.workerLanes?.() ?? [],
    drain: async () => ({ done: 0, failed: 0 }),
    sweep: async () => {
      for (const step of registration.drainSteps ?? []) await step.run();
    },
    now,
    sleep,
  });
  return { pool, worker };
});
await allEnded;
const tookMs = now() - startedAt;
const busyQueries = queries;
await Promise.all(processes.map(({ worker }) => worker.stop()));

const of = <T,>(rows: T[]) => rows[0];
const runs = await main.db
  .select({ requestedBy: sandboxRuns.requestedBy, runs: count() })
  .from(sandboxRuns)
  .where(eq(sandboxRuns.projectId, projectId))
  .groupBy(sandboxRuns.requestedBy);
const vms = of(await main.db.select({ n: count() }).from(sandboxVms).where(eq(sandboxVms.projectId, projectId)));
const passed = of(
  (await main.db.execute(
    sql`select count(*)::int as n from eval_trials t join eval_experiments e on e.id = t.experiment_id where e.project_id = ${projectId} and t.result = 'pass'`,
  )).rows as Array<{ n: number }>,
);
const result = {
  limit: LIMIT,
  evals: EVALS,
  trials: TRIALS,
  minutes: minutes(tookMs),
  trialsPerMinute: Math.round(TRIALS / (tookMs / 60_000)),
  runEndsMinutes: runIds.map((id) => minutes(endedAfter.get(id) ?? 0)),
  passed: passed?.n,
  trialsStartedTwice: runs.filter((one) => one.runs > 1).length,
  sandboxRuns: runs.reduce((sum, one) => sum + one.runs, 0),
  scorings: judged,
  vmStarts: vms?.n,
  peak,
  queriesPerTrial: Math.round(busyQueries / TRIALS),
};
console.log(JSON.stringify(result));
await Promise.all([main.pool.end(), ...processes.map(({ pool }) => pool.end())]);
process.exit(0);

function minutes(ms: number): number {
  return Math.round(ms / 6_000) / 10;
}
