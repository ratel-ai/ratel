import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { EvalJudge } from "@/lib/contracts/eval-judge";
import { resolveProjectFromBearer } from "@/lib/platform/api-key-bearer";
import { apiKeyPolicy } from "@/lib/platform/api-keys/policy";
import { BEARER_ROUTE_SCOPES } from "@/lib/platform/api-keys/routes";
import type { ApiKeyScope } from "@/lib/platform/api-keys/scopes";
import type { SandboxRun, SandboxVersionSummary, StartRunResult } from "@/lib/views/sandboxes";
import { createDrizzleCaseStore } from "../adapters/drizzle-case-store";
import { createDrizzleDatasetStore } from "../adapters/drizzle-dataset-store";
import { createDrizzleEvalStore } from "../adapters/drizzle-eval-store";
import { createDrizzleExperimentStore } from "../adapters/drizzle-experiment-store";
import { createDrizzleJudgeBudget } from "../adapters/drizzle-judge-budget";
import type { CaseContent } from "../domain/case";
import type { EvalScorer } from "../domain/eval";
import { countTrials, unscored } from "../domain/experiment";
import { buildPredefined } from "../domain/predefined-scorers";
import {
  advanceExperiment,
  CLAIM_STOPPED_MS,
  type ExperimentDeps,
  MAX_RUNNING_EXPERIMENTS,
  MAX_SCORING_TRIES,
  MAX_START_WAIT_MS,
  OPEN_TRIALS,
  startExperiment,
} from "../experiments";
import {
  type ConsoleDeps,
  handleGetByKey,
  handleListByKey,
  handleStartByKey,
  handleStartByMember,
  handleTrialEvidence,
  type KeyDeps,
} from "../experiments-api";
import {
  content,
  createEvalsDb,
  evalContent,
  fakeLibrary,
  fakeTraceSource,
  inEval,
  NO_REFUND,
  ORGANIZATION_ID,
  OTHER_PROJECT_ID,
  PROJECT_ID,
  seedEval,
} from "./support";

const SUBJECT = { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID };
const COMMIT = "b".repeat(40);
const VERSION: SandboxVersionSummary = {
  id: "66666666-6666-4666-8666-666666666666",
  projectId: PROJECT_ID,
  sandboxId: "77777777-7777-4777-8777-777777777777",
  name: "support-demo",
  git: { commit: COMMIT, dirty: false },
  status: "ready",
  createdAt: new Date(),
  tools: [],
  params: [
    { name: "model", type: "string", default: null, description: null, options: [] },
    { name: "depth", type: "number", default: 1, description: null, options: [] },
  ],
};
const JUDGE: EvalScorer = {
  id: "judge",
  name: "Polite",
  gating: false,
  definition: { kind: "judge", config: { prompt: "Is it polite?", output: "boolean" } },
};

type Started = {
  versionId: string;
  input: unknown;
  options: { params?: object; fixtures?: object };
};

async function setup() {
  const { db, client } = await createEvalsDb();
  const refunds = await seedEval(db);
  const evals = createDrizzleEvalStore(db);
  const cases = inEval(createDrizzleCaseStore(db), refunds.id);
  const experiments = createDrizzleExperimentStore(db);
  const runs = new Map<string, SandboxRun>();
  const started: Started[] = [];
  let versions = [VERSION];
  let refuse: ((n: number) => Exclude<StartRunResult, { ok: true }> | null) | null = null;
  let clock = Date.parse("2026-11-25T10:00:00Z");
  const judge: EvalJudge = {
    provider: "openai",
    model: "m",
    payer: "ratel",
    usdPerInputToken: 0.001,
    ask: async ({ options }) => ({
      answer: { choice: options[0]?.id ?? "", confidence: 0.9 },
      inputTokens: 10,
    }),
  };
  const deps: ExperimentDeps = {
    cases,
    evals,
    experiments,
    datasets: createDrizzleDatasetStore(db),
    traces: fakeTraceSource(),
    library: fakeLibrary(),
    sandboxes: {
      enabled: async () => true,
      listVersions: async () => versions,
      getVersion: async (projectId, id) =>
        versions.find((version) => version.id === id && version.projectId === projectId) ?? null,
      startRun: async (versionId, input, options) => {
        const no = refuse?.(started.length) ?? null;
        started.push({ versionId, input, options });
        if (no) return no;
        const id = crypto.randomUUID();
        const run = {
          id,
          projectId: options.projectId,
          versionId,
          status: "running",
          result: null,
          reason: null,
          traceId: null,
        } as unknown as SandboxRun;
        runs.set(id, run);
        return { ok: true, run };
      },
      getRun: async (projectId, id) => {
        const run = runs.get(id);
        return run?.projectId === projectId ? run : null;
      },
    },
    judge: {
      judge: { judgeFor: async () => judge },
      limits: { dailyBudgetUsd: async () => 100 },
      budget: createDrizzleJudgeBudget(db),
      recordModelCall: () => {},
      now: () => new Date(clock),
    },
    now: () => new Date(clock),
  };
  /** A row of the dataset of the eval. It counts at once. */
  const addCase = async (
    name: string,
    over: Partial<CaseContent> = {},
    labels: string[] = [],
    evalId = refunds.id,
  ) => {
    const made = await cases.create({
      projectId: PROJECT_ID,
      evalId,
      name,
      labels,
      content: content(over),
      createdBy: "user_1",
    });
    assert.ok(typeof made === "object");
    return made;
  };
  /** An eval with these scorers. */
  const evalWith = async (name: string, scorers: EvalScorer[]) =>
    (await seedEval(db, { name, content: { scorers } })).id;
  /** An eval with this content. */
  const evalOf = async (name: string, over: Parameters<typeof evalContent>[0]) =>
    (await seedEval(db, { name, content: over })).id;
  const start = async (over: Partial<Parameters<typeof startExperiment>[1]> = {}) => {
    const result = await startExperiment(
      SUBJECT,
      {
        mayCopyContent: true,
        sandboxVersion: "latest",
        trialsPerCase: 3,
        params: {},
        startedBy: "user_1",
        ...over,
      },
      deps,
    );
    assert.ok(result.ok, JSON.stringify(result));
    return result.experiment;
  };
  const end = (run: SandboxRun, over: Partial<SandboxRun> = {}, output: unknown = "No.") =>
    Object.assign(run, {
      status: "completed",
      traceId: "c".repeat(32),
      result: {
        v: 1,
        runId: run.id,
        status: "completed",
        output,
        toolCalls: [],
        usage: { durationMs: 900, costUsd: 0.01 },
        traceId: "c".repeat(32),
      },
      ...over,
    });
  return {
    client,
    cases,
    evals,
    evalWith,
    evalOf,
    deps,
    runs,
    started,
    addCase,
    start,
    end,
    trials: experiments.trials,
    step: (experiment: Awaited<ReturnType<typeof start>>) => advanceExperiment(experiment, deps),
    setVersions: (next: SandboxVersionSummary[]) => {
      versions = next;
    },
    setRefuse: (next: typeof refuse) => {
      refuse = next;
    },
    pass: (ms: number) => {
      clock += ms;
    },
    table: async (name: string) =>
      (await client.query<Record<string, unknown>>(`select * from ${name} order by id`)).rows,
  };
}

test("two cases make 6 trials and 6 sandbox runs, each in a new instance", async () => {
  const t = await setup();
  const fixtures = [{ tool: "refund_order", arguments: { a: 1 }, result: { ok: true } }];
  await t.addCase("one", { toolFixtures: fixtures });
  await t.addCase("two", { earlierTurns: [{ role: "user", text: "hi" }] });
  const experiment = await t.start({ params: { model: "x" } });
  assert.deepEqual(experiment.caseVersions.map(({ name }) => name).sort(), ["one", "two"]);
  assert.deepEqual(await t.step(experiment), { started: 6, finished: 0, closed: false });
  const trials = await t.trials(experiment.id);
  assert.equal(trials.length, 6);
  assert.deepEqual(
    trials.map(({ index }) => index),
    [0, 1, 2, 0, 1, 2],
  );
  assert.equal(new Set(trials.map(({ sandboxRunId }) => sandboxRunId)).size, 6);
  assert.equal(t.runs.size, 6);
  const one = t.started.filter(({ options }) => options.fixtures?.toString() !== "");
  assert.equal(one.length, 3);
  assert.deepEqual(one[0]?.options.fixtures, fixtures);
  assert.deepEqual(one[0]?.options.params, { model: "x" });
  assert.deepEqual(one[0]?.input, { message: "refund A200" });
  for (const { options } of t.started) assert.deepEqual(options.params, { model: "x" });
  const two = t.started.filter(({ input }) => JSON.stringify(input).includes("messages"));
  assert.equal(two.length, 3);
  assert.deepEqual(two[0]?.input, {
    message: "refund A200",
    messages: [{ role: "user", content: "hi" }],
  });
});

test("a run with a label takes only the cases with that label, with its name", async () => {
  const t = await setup();
  await t.addCase("refund one", {}, ["refunds"]);
  await t.addCase("refund two", {}, ["refunds", "smoke"]);
  await t.addCase("status", {}, ["status"]);
  const experiment = await t.start({ label: "refunds", name: "Refunds on the new prompt" });
  assert.deepEqual(experiment.caseVersions.map(({ name }) => name).sort(), [
    "refund one",
    "refund two",
  ]);
  assert.equal(experiment.labelFilter, "refunds");
  assert.equal(experiment.name, "Refunds on the new prompt");
  const [row] = await t.table("eval_experiments");
  assert.equal(row?.label_filter, "refunds");
  assert.equal(row?.name, "Refunds on the new prompt");
  const all = await t.start();
  assert.equal(all.caseVersions.length, 3);
  assert.equal(all.labelFilter, null);
  assert.equal(all.name, null);
  const none = await startExperiment(
    SUBJECT,
    {
      mayCopyContent: true,
      sandboxVersion: "latest",
      trialsPerCase: 1,
      params: {},
      startedBy: "u",
      label: "nope",
    },
    t.deps,
  );
  assert.deepEqual(none, {
    ok: false,
    reason: "no_cases",
    message: "No case has the label nope.",
  });
});

test("a param that the version does not declare, or of the wrong type, is refused with the reason", async () => {
  const t = await setup();
  await t.addCase("one");
  const start = (params: Record<string, unknown>) =>
    startExperiment(
      SUBJECT,
      { mayCopyContent: true, sandboxVersion: "latest", trialsPerCase: 1, params, startedBy: "u" },
      t.deps,
    );
  assert.deepEqual(await start({ temperature: 1 }), {
    ok: false,
    reason: "invalid_params",
    message: "The version does not declare the param temperature.",
  });
  assert.deepEqual(await start({ depth: "deep" }), {
    ok: false,
    reason: "invalid_params",
    message: "The param depth must be a number.",
  });
  assert.deepEqual(await start({ earlierTurns: [] }), {
    ok: false,
    reason: "invalid_params",
    message: "The version does not declare the param earlierTurns.",
  });
  assert.ok((await start({ model: "x", depth: 2 })).ok);
});

test("the experiment records the version, the commit, the params, the cases and the scorers", async () => {
  const t = await setup();
  const judged = await t.evalWith("judged", [NO_REFUND, JUDGE]);
  const made = await t.addCase("one", {}, [], judged);
  const experiment = await t.start({ params: { model: "x" } });
  const versionId = made.versions[0]?.id ?? "";
  assert.equal(experiment.sandboxVersionId, VERSION.id);
  assert.equal(experiment.gitCommit, COMMIT);
  assert.deepEqual(experiment.params, { model: "x" });
  assert.deepEqual(experiment.caseVersions, [
    { caseId: made.id, versionId, number: 1, name: "one", evalId: judged },
  ]);
  const [judgedVersion] = (await t.evals.get(PROJECT_ID, judged))?.versions ?? [];
  assert.deepEqual(experiment.evalVersions, [
    {
      evalId: judged,
      versionId: judgedVersion?.id,
      number: 1,
      name: "judged",
      params: { model: "x" },
      trials: 3,
    },
  ]);
  const snapshots = experiment.scorerSnapshots[versionId] ?? [];
  assert.deepEqual(
    snapshots.map(({ id, gating }) => [id, gating]),
    [
      ["no-refund", true],
      ["judge", false],
    ],
  );
  for (const { hash } of snapshots) assert.match(hash, /^[0-9a-f]{64}$/);
});

test("the results: pass with an advisory judge, fail of a check, fail of the agent, invalid", async () => {
  const t = await setup();
  await t.addCase("one", {}, [], await t.evalWith("judged", [NO_REFUND, JUDGE]));
  const experiment = await t.start({ trialsPerCase: 5 });
  await t.step(experiment);
  const trials = await t.trials(experiment.id);
  const [a, b, c, d, e] = trials.map(({ sandboxRunId }) => t.runs.get(sandboxRunId ?? ""));
  assert.ok(a && b && c && d && e);
  t.end(a);
  t.end(b);
  b.result?.toolCalls.push({ name: "refund_order", arguments: {}, source: "fake" });
  t.end(c, { status: "failed" });
  Object.assign(c.result ?? {}, { status: "failed", error: { type: "Error", message: "boom" } });
  Object.assign(d, { status: "infra_error", reason: "The instance did not start." });
  Object.assign(e, { status: "timed_out", reason: "The run had no result before its timeout." });
  assert.deepEqual(await t.step(experiment), { started: 0, finished: 5, closed: true });

  const done = await t.trials(experiment.id);
  assert.deepEqual(
    done.map(({ result }) => result),
    ["pass", "fail", "fail", "invalid", "invalid"],
  );
  assert.deepEqual(
    done[0]?.scorers.map(({ scorerId, status }) => [scorerId, status]),
    [
      ["no-refund", "pass"],
      ["judge", "pass"],
    ],
  );
  assert.match(done[0]?.scorers[1]?.reason ?? "", /^Yes, with a confidence of 90%/);
  assert.deepEqual(
    [done[0]?.costUsd, done[0]?.durationMs, done[0]?.traceId],
    [0.01, 900, "c".repeat(32)],
  );
  const evidence = await t.deps.experiments.trialEvidence(PROJECT_ID, done[0]?.id ?? "");
  assert.equal(evidence?.output, "No.");
  assert.equal(done[2]?.reason, "Error: boom");
  assert.match(done[3]?.reason ?? "", /^infra_error: /);
  assert.match(done[4]?.reason ?? "", /^timed_out: /);
  const stored = await t.deps.experiments.get(PROJECT_ID, experiment.id);
  assert.deepEqual([stored?.state, stored?.finishedAt !== null], ["completed", true]);
});

test("each trial compares with the expected answer of its row, and no judge runs", async () => {
  const t = await setup();
  let asked = 0;
  t.deps.judge.judge = {
    judgeFor: async () => {
      asked += 1;
      return null;
    },
  };
  const exact = await t.evalWith("exact", [
    {
      id: "route",
      name: "Right route",
      gating: true,
      definition: { kind: "check", config: { path: "output.route", op: "equals_expected" } },
    },
  ]);
  await t.addCase("right", { expectedOutput: "refund" }, [], exact);
  await t.addCase("wrong", { expectedOutput: "reject" }, [], exact);
  await t.addCase("no answer", {}, [], exact);
  const experiment = await t.start({ trialsPerCase: 1 });
  await t.step(experiment);
  for (const run of t.runs.values()) t.end(run, {}, { route: "refund" });
  await t.step(experiment);
  const names = new Map(experiment.caseVersions.map((one) => [one.versionId, one.name]));
  const results = (await t.trials(experiment.id)).map(({ caseVersionId, result, scorers }) => [
    names.get(caseVersionId),
    { result, status: scorers[0]?.status, reason: scorers[0]?.reason },
  ]);
  assert.deepEqual(Object.fromEntries(results), {
    right: {
      result: "pass",
      status: "pass",
      reason: 'The expected answer is "refund". The value of output.route is "refund".',
    },
    wrong: {
      result: "fail",
      status: "fail",
      reason: 'The expected answer is "reject". The value of output.route is "refund".',
    },
    "no answer": {
      result: "invalid",
      status: "not_scored",
      reason: "The row has no expected answer.",
    },
  });
  assert.equal(asked, 0);
});

test("the judge of the expected answer is not asked for a row with none; an own judge is", async () => {
  const t = await setup();
  const judge = await t.deps.judge.judge.judgeFor(SUBJECT);
  const asked: string[] = [];
  t.deps.judge.judge = {
    judgeFor: async () =>
      judge && {
        ...judge,
        ask: async (request) => {
          asked.push(request.instructions);
          return judge.ask(request);
        },
      },
  };
  const matches = buildPredefined("matches_expected", {});
  assert.ok(matches.ok);
  const judged = await t.evalWith("judged", [
    {
      id: "matches",
      name: "Matches",
      gating: true,
      definition: matches.definition,
      ref: { source: "predefined", key: "matches_expected", settings: {} },
    },
    // An own judge scorer, also when it asks the same question.
    { id: "own", name: "Own", gating: false, definition: matches.definition },
  ]);
  await t.addCase("with", { expectedOutput: "No." }, [], judged);
  await t.addCase("without", {}, [], judged);
  const experiment = await t.start({ trialsPerCase: 1 });
  await t.step(experiment);
  for (const run of t.runs.values()) t.end(run);
  await t.step(experiment);
  const names = new Map(experiment.caseVersions.map((one) => [one.versionId, one.name]));
  const results = (await t.trials(experiment.id)).map(({ caseVersionId, result, scorers }) => [
    names.get(caseVersionId),
    [result, ...scorers.map(({ status }) => status)],
  ]);
  assert.deepEqual(Object.fromEntries(results), {
    with: ["pass", "pass", "pass"],
    without: ["invalid", "not_scored", "pass"],
  });
  const without = (await t.trials(experiment.id)).find(({ result }) => result === "invalid");
  assert.equal(without?.scorers[0]?.reason, "The row has no expected answer.");
  // Two questions for each judge that is asked: both judges of one row, one judge of the other.
  assert.equal(asked.length, 6);
});

test("the row and its frozen lists do not change after the start", async () => {
  const t = await setup();
  const made = await t.addCase("one");
  const experiment = await t.start();
  const [before] = await t.table("eval_experiments");
  // An edit of the case adds a version. The run keeps the version that it froze.
  const editedCase = await t.cases.update(
    PROJECT_ID,
    made.id,
    { name: "renamed", labels: ["x"], content: content({ expectedOutput: "changed" }) },
    { versionId: made.versions[0]?.id ?? "" },
    new Date(),
  );
  assert.ok(typeof editedCase === "object");
  assert.equal(editedCase.versions[0]?.number, 2);
  // An edit of the eval adds a version. The run keeps the version that it froze.
  const frozenEval = experiment.evalVersions[0];
  assert.ok(frozenEval);
  const edited = await t.evals.update(
    PROJECT_ID,
    frozenEval.evalId,
    {
      name: "Refunds",
      taskId: null,
      content: evalContent({ scorers: [{ ...JUDGE, gating: true }] }),
    },
    frozenEval.versionId,
    { userId: "user_1", now: new Date() },
  );
  assert.ok(typeof edited === "object");
  assert.equal(edited.versions[0]?.number, 2);
  await t.step(experiment);
  for (const run of t.runs.values()) t.end(run);
  await t.step(experiment);
  const [after] = await t.table("eval_experiments");
  const fixed = ({ state: _, finished_at: __, ...rest }: Record<string, unknown>) => rest;
  assert.deepEqual(fixed(after ?? {}), fixed(before ?? {}));
  const trials = await t.table("eval_trials");
  assert.deepEqual((await t.trials(experiment.id))[0]?.scorers[0]?.scorerId, "no-refund");

  // A late step, and a second finish, change nothing. A new run is a new experiment.
  await t.step(experiment);
  for (const { id } of await t.trials(experiment.id)) {
    await t.deps.experiments.finish(id, {
      result: "fail",
      reason: "late",
      output: 1,
      toolCalls: [],
      scorers: [],
      costUsd: 1,
      durationMs: 1,
      traceId: null,
    });
  }
  assert.deepEqual(await t.table("eval_trials"), trials);
  const next = await t.start();
  assert.notEqual(next.id, experiment.id);
  assert.deepEqual(
    next.evalVersions.map(({ number }) => number),
    [2],
  );
  assert.deepEqual(
    await t.deps.experiments.get(PROJECT_ID, experiment.id).then((e) => e?.state),
    "completed",
  );
});

test("no route changes an experiment", () => {
  const api = fileURLToPath(new URL("../../../../app/api", import.meta.url));
  const methods = ["v1/evals/experiments", "projects/[projectId]/evals/experiments"].flatMap(
    (folder) =>
      readdirSync(join(api, folder), { recursive: true })
        .map(String)
        .filter((file) => file.endsWith("route.ts"))
        .flatMap((file) => {
          const text = readFileSync(join(api, folder, file), "utf8");
          return [...text.matchAll(/export const (GET|POST|PUT|PATCH|DELETE)/g)].map(
            ([, method]) => `${method} ${folder}/${file}`,
          );
        }),
  );
  assert.deepEqual(methods.sort(), [
    "GET projects/[projectId]/evals/experiments/[experimentId]/comparison/route.ts",
    "GET projects/[projectId]/evals/experiments/trials/[trialId]/route.ts",
    "GET v1/evals/experiments/[experimentId]/comparison/route.ts",
    "GET v1/evals/experiments/[experimentId]/route.ts",
    "GET v1/evals/experiments/route.ts",
    "POST projects/[projectId]/evals/experiments/route.ts",
    "POST v1/evals/experiments/route.ts",
  ]);
});

test("a refused start makes the trial invalid with the name of the limit", async () => {
  const t = await setup();
  await t.addCase("one");
  t.setRefuse((n) =>
    n === 1
      ? {
          ok: false,
          reason: "limit_reached",
          limit: "sandbox_runs_per_day",
          max: 1,
          current: 1,
          message: "The limit is reached.",
        }
      : null,
  );
  const experiment = await t.start();
  await t.step(experiment);
  const [, refused] = await t.trials(experiment.id);
  assert.equal(refused?.result, "invalid");
  assert.match(refused?.reason ?? "", /sandbox_runs_per_day/);
  assert.equal(countTrials(await t.trials(experiment.id)).open, 2);
});

test("a start that throws, a run that is gone and a claim of an ended process are invalid", async () => {
  const t = await setup();
  await t.addCase("one");
  const experiment = await t.start();
  const [claimed] = await t.deps.experiments.claimStarts(experiment, 1, t.deps.now());
  t.pass(CLAIM_STOPPED_MS + 1000);
  t.setRefuse(() => {
    throw new Error("down");
  });
  await t.step(experiment);
  const trials = await t.trials(experiment.id);
  assert.equal(claimed?.id, trials[0]?.id);
  assert.deepEqual(
    trials.map(({ result, reason }) => [result, reason]),
    [
      ["invalid", "The start was interrupted."],
      ["invalid", "The run did not start."],
      ["invalid", "The run did not start."],
    ],
  );
});

test("a scoring of an ended process starts again, and two steps score a trial one time", async () => {
  const t = await setup();
  await t.addCase("one");
  const experiment = await t.start({ trialsPerCase: 1 });
  await t.step(experiment);
  for (const run of t.runs.values()) t.end(run);
  const [trial] = await t.trials(experiment.id);
  assert.ok(trial);
  assert.equal(await t.deps.experiments.claimScoring(trial, t.deps.now()), 1);
  assert.equal(await t.deps.experiments.claimScoring(trial, t.deps.now()), null);
  assert.equal((await t.step(experiment)).finished, 0);
  t.pass(CLAIM_STOPPED_MS + 1000);
  assert.deepEqual(await t.step(experiment), { started: 0, finished: 1, closed: true });
});

type Setup = Awaited<ReturnType<typeof setup>>;

/** The provider fails for each run that goes on, before its agent starts. */
function failOpen(t: Setup, over: Partial<SandboxRun> = {}) {
  for (const run of t.runs.values()) {
    if (run.status !== "running" && run.status !== "queued") continue;
    const failed = { status: "infra_error", notStarted: true, reason: "The service is down." };
    Object.assign(run, failed, { finishedAt: t.deps.now(), ...over });
  }
}

test("an outage with no end closes the run after 10 tries, with the provider error", async () => {
  const t = await setup();
  for (const name of ["one", "two", "three"]) await t.addCase(name);
  const experiment = await t.start({ trialsPerCase: 10 });
  await t.step(experiment);
  assert.equal(t.started.length, OPEN_TRIALS);
  const from = t.deps.now().getTime();
  for (let closed = false; !closed; t.pass(15_000)) {
    failOpen(t);
    closed = (await t.step(experiment)).closed;
    // The next try gets a VM each time, and a step sees it before it fails.
    for (const run of t.runs.values()) {
      if (run.status === "running") Object.assign(run, { startedAt: t.deps.now() });
    }
    await t.step(experiment);
    assert.ok(t.deps.now().getTime() - from < 45 * 60_000, "the run ends");
  }
  assert.ok(t.deps.now().getTime() - from >= 25 * 60_000, "it waits for about half an hour");
  const trials = await t.trials(experiment.id);
  assert.deepEqual(countTrials(trials), { pass: 0, fail: 0, invalid: 30, open: 0 });
  for (const { reason } of trials) {
    assert.equal(reason, "No machine started in 10 tries. The service is down.");
  }
});

test("in an outage one trial tries the provider after a pause, and the others start when it has a VM", async () => {
  const t = await setup();
  await t.addCase("one");
  const experiment = await t.start({ trialsPerCase: 10 });
  await t.step(experiment);
  failOpen(t);
  await t.step(experiment);
  assert.equal(t.started.length, 10, "no try at once");
  t.pass(15_000);
  await t.step(experiment);
  assert.equal(t.started.length, 11);
  for (const run of t.runs.values()) if (run.status === "running") run.status = "queued";
  t.pass(60_000);
  await t.step(experiment);
  assert.equal(t.started.length, 11, "the others wait while the VM starts");
  for (const run of t.runs.values()) {
    if (run.status === "queued") Object.assign(run, { status: "running", startedAt: t.deps.now() });
  }
  await t.step(experiment);
  assert.equal(t.started.length, 20);
  for (const run of t.runs.values())
    if (run.status === "running") t.end(run, { startedAt: t.deps.now() });
  assert.equal((await t.step(experiment)).closed, true);
  assert.equal(await t.deps.experiments.outageOf(experiment.id), null);
});

test("in an outage, a failure of no known kind ends its own trial only, and a refused account ends the run", async () => {
  const t = await setup();
  await t.addCase("one");
  const experiment = await t.start({ trialsPerCase: 10 });
  await t.step(experiment);
  failOpen(t);
  await t.step(experiment);
  t.pass(15_000);
  await t.step(experiment);
  // As a process of the version before this one stores each failure.
  failOpen(t, { notStarted: undefined, startedAt: null, errorCode: "infra_error" });
  await t.step(experiment);
  assert.equal(countTrials(await t.trials(experiment.id)).invalid, 1);
  failOpen(t, { notStarted: undefined, startedAt: null, errorCode: "provider_refused" });
  assert.equal((await t.step(experiment)).closed, true);
  assert.equal(countTrials(await t.trials(experiment.id)).invalid, 10);
});

test("a full VM between two failures is no failure, and each step can take the next free place", async () => {
  const t = await setup();
  await t.addCase("one");
  const experiment = await t.start({ trialsPerCase: 10 });
  await t.step(experiment);
  failOpen(t);
  await t.step(experiment);
  t.setRefuse(() => ({ ok: false, reason: "vm_busy", message: "full" }));
  for (let step = 0; step < 40; step += 1) {
    t.pass(60_000);
    await t.step(experiment);
  }
  t.setRefuse(null);
  await t.step(experiment);
  failOpen(t);
  await t.step(experiment);
  assert.equal(countTrials(await t.trials(experiment.id)).invalid, 0);
  assert.equal((await t.deps.experiments.outageOf(experiment.id))?.failures, 2);
});

test("a slow step does not put a trial back whose next sandbox run goes on", async () => {
  const t = await setup();
  await t.addCase("one");
  const experiment = await t.start({ trialsPerCase: 1 });
  await t.step(experiment);
  failOpen(t);
  const { getRun } = t.deps.sandboxes;
  const hasRead = Promise.withResolvers<void>();
  const goOn = Promise.withResolvers<void>();
  const slowDeps: ExperimentDeps = {
    ...t.deps,
    sandboxes: {
      ...t.deps.sandboxes,
      getRun: async (projectId, id) => {
        const run = structuredClone(await getRun(projectId, id));
        hasRead.resolve();
        await goOn.promise;
        return run;
      },
    },
  };
  const slow = advanceExperiment(experiment, slowDeps);
  await hasRead.promise;
  await t.step(experiment);
  t.pass(15_000);
  await t.step(experiment);
  assert.equal(t.runs.size, 2);
  goOn.resolve();
  await slow;
  t.pass(60_000);
  await t.step(experiment);
  assert.equal(t.runs.size, 2, "no third run");
  assert.equal((await t.trials(experiment.id))[0]?.state, "running");
});

test("a scoring that always fails ends its trial after 3 tries, with the error, and the run ends", async () => {
  const t = await setup();
  await t.addCase("one");
  const experiment = await t.start({ trialsPerCase: 1 });
  await t.step(experiment);
  for (const run of t.runs.values()) t.end(run);
  let tries = 0;
  t.deps.experiments = {
    ...t.deps.experiments,
    caseVersion: async () => {
      tries += 1;
      throw new RangeError("the captured text of the trial");
    },
  };
  for (let step = 1; step < MAX_SCORING_TRIES; step += 1) {
    assert.deepEqual(await t.step(experiment), { started: 0, finished: 0, closed: false });
    t.pass(CLAIM_STOPPED_MS + 1000);
  }
  assert.deepEqual(await t.step(experiment), { started: 0, finished: 1, closed: true });
  assert.equal(tries, 3);
  const [trial] = await t.trials(experiment.id);
  assert.equal(trial?.result, "invalid");
  assert.equal(trial?.reason, "The scoring failed 3 times (RangeError).");
});

test("a scoring that fails one time is tried again, and its trial gets its result", async () => {
  const t = await setup();
  await t.addCase("one");
  const experiment = await t.start({ trialsPerCase: 1 });
  await t.step(experiment);
  for (const run of t.runs.values()) t.end(run);
  const { caseVersion } = t.deps.experiments;
  let failed = false;
  t.deps.experiments = {
    ...t.deps.experiments,
    caseVersion: async (id) => {
      if (failed) return caseVersion(id);
      failed = true;
      throw new Error("database gone");
    },
  };
  assert.equal((await t.step(experiment)).finished, 0);
  t.pass(CLAIM_STOPPED_MS + 1000);
  assert.deepEqual(await t.step(experiment), { started: 0, finished: 1, closed: true });
  assert.equal((await t.trials(experiment.id))[0]?.result, "pass");
});

test("an exact scorer follows the limits: 3 scorings, and a failure of the provider is no result", async () => {
  const t = await setup();
  const definition = { kind: "check", config: { path: "output.route", op: "equals_expected" } };
  const scorer = { id: "route", name: "Right route", gating: true, definition } as EvalScorer;
  const exact = await t.evalWith("exact", [scorer]);
  await t.addCase("one", { expectedOutput: "refund" }, [], exact);
  const experiment = await t.start({ trialsPerCase: 2 });
  await t.step(experiment);
  failOpen(t);
  await t.step(experiment);
  const waiting = await t.trials(experiment.id);
  assert.deepEqual(countTrials(waiting), { pass: 0, fail: 0, invalid: 0, open: 2 });
  t.pass(15_000);
  // One trial tries the provider, and the other one starts when it has a VM.
  for (const _ of [1, 2]) {
    await t.step(experiment);
    for (const run of t.runs.values()) {
      if (run.status === "running") Object.assign(run, { startedAt: t.deps.now() });
    }
  }
  await t.step(experiment);
  for (const run of t.runs.values()) {
    if (run.status === "running") t.end(run, { startedAt: t.deps.now() }, { route: "refund" });
  }
  const broken = waiting[0]?.id;
  const { finish } = t.deps.experiments;
  const scored: unknown[] = [];
  t.deps.experiments.finish = async (id, outcome) => {
    if (id !== broken || !outcome.scorers.length) return finish(id, outcome);
    scored.push(outcome.scorers[0]?.status);
    throw new Error("database gone");
  };
  for (let step = 0; step < MAX_SCORING_TRIES; step += 1) {
    await t.step(experiment).catch(() => {});
    t.pass(CLAIM_STOPPED_MS + 1000);
  }
  assert.deepEqual(scored, ["pass", "pass", "pass"]);
  const ended = (await t.trials(experiment.id)).map(({ id, result, reason, scorers }) => [
    id === broken,
    result,
    reason,
    scorers.map(({ status }) => status),
  ]);
  assert.deepEqual(
    new Map(ended.map(([key, ...rest]) => [key, rest])),
    new Map<unknown, unknown>([
      [true, ["invalid", "The scoring failed 3 times (Error).", []]],
      [false, ["pass", null, ["pass"]]],
    ]),
  );
});

test("a trial that is scored again gives the judge each tool call again", async () => {
  const t = await setup();
  t.deps.judge.limits = { dailyBudgetUsd: async () => null };
  await t.addCase("one", {}, [], await t.evalWith("judged", [NO_REFUND, JUDGE]));
  const experiment = await t.start({ trialsPerCase: 1 });
  await t.step(experiment);
  for (const run of t.runs.values()) {
    t.end(run);
    run.result?.toolCalls.push(
      { name: "search", arguments: {}, result: "x".repeat(200_000), source: "fake" },
      { name: "cancel_order", arguments: { id: "A200" }, result: "cancelled", source: "fake" },
    );
  }
  const read: string[] = [];
  const judge = await t.deps.judge.judge.judgeFor(SUBJECT);
  assert.ok(judge);
  t.deps.judge.judge.judgeFor = async () => ({
    ...judge,
    ask: async (request) => {
      read.push(request.input);
      if (read.length === 1) throw new Error("the judge is away");
      return judge.ask(request);
    },
  });
  const { finish } = t.deps.experiments;
  t.deps.experiments.finish = async () => {
    throw new Error("database gone");
  };
  assert.equal((await t.step(experiment)).finished, 0);
  assert.equal(read.length, 1);
  t.deps.experiments.finish = finish;
  t.pass(CLAIM_STOPPED_MS + 1000);
  assert.deepEqual(await t.step(experiment), { started: 0, finished: 1, closed: true });
  assert.ok(read.length > 1);
  for (const input of read) {
    assert.match(input, /search/);
    assert.match(input, /cancel_order.*A200/);
    assert.match(input, /cancelled/);
  }
  const [trial] = await t.trials(experiment.id);
  assert.equal(trial?.scorers.find(({ kind }) => kind === "judge")?.status, "pass");
});

test("a run that cannot be read, and a scoring whose process always ends, close their run too", async () => {
  const t = await setup();
  await t.addCase("one");
  const unreadable = await t.start({ trialsPerCase: 1 });
  await t.step(unreadable);
  const { getRun } = t.deps.sandboxes;
  t.deps.sandboxes.getRun = async () => {
    throw new TypeError("no such column");
  };
  for (let step = 0; step < MAX_SCORING_TRIES; step += 1) {
    await t.step(unreadable);
    t.pass(CLAIM_STOPPED_MS + 1000);
  }
  assert.equal(
    (await t.trials(unreadable.id))[0]?.reason,
    "The scoring failed 3 times (TypeError).",
  );
  t.deps.sandboxes.getRun = getRun;

  const killed = await t.start({ trialsPerCase: 1 });
  await t.step(killed);
  for (const run of t.runs.values()) t.end(run);
  const [trial] = await t.trials(killed.id);
  assert.ok(trial);
  for (let step = 0; step < MAX_SCORING_TRIES; step += 1) {
    await t.deps.experiments.claimScoring(trial, t.deps.now());
    t.pass(CLAIM_STOPPED_MS + 1000);
    await t.deps.experiments.releaseStoppedScorings(killed.id, t.deps.now());
  }
  assert.equal((await t.step(killed)).closed, true);
  assert.equal((await t.trials(killed.id))[0]?.reason, "The scoring was interrupted 3 times.");
});

test("a large experiment has a limited number of open trials", async () => {
  const t = await setup();
  for (let n = 0; n < 8; n += 1) await t.addCase(`case ${n}`);
  const experiment = await t.start();
  assert.equal((await t.step(experiment)).started, OPEN_TRIALS);
  assert.equal((await t.step(experiment)).started, 0);
  for (const run of t.runs.values()) t.end(run);
  assert.deepEqual(await t.step(experiment), { started: 4, finished: 20, closed: false });
  for (const run of t.runs.values()) t.end(run);
  assert.equal((await t.step(experiment)).closed, true);
});

test("two processes start each trial one time", async () => {
  const t = await setup();
  await t.addCase("one");
  const experiment = await t.start();
  await Promise.all([t.step(experiment), t.step(experiment)]);
  assert.equal(t.started.length, 3);
});

test("the newest ready version of a start is never one of a pull request", async () => {
  const t = await setup();
  await t.addCase("one");
  const pullRequest = {
    ...VERSION,
    id: OTHER_PROJECT_ID,
    origin: { branch: "fix/refund", pullRequest: 12, pullRequestTitle: null },
    onlyById: true,
  };
  t.setVersions([pullRequest, VERSION]);
  assert.equal((await t.start()).sandboxVersionId, VERSION.id);
  t.setVersions([pullRequest]);
  const refused = await startExperiment(
    SUBJECT,
    {
      mayCopyContent: true,
      sandboxVersion: "latest",
      trialsPerCase: 1,
      params: {},
      startedBy: "u",
    },
    t.deps,
  );
  assert.ok(!refused.ok);
  assert.match(refused.message, /No sandbox has a ready version of the default branch/);
});

test("refusals of a start", async () => {
  const t = await setup();
  const start = (sandboxVersion = "latest", trialsPerCase = 3) =>
    startExperiment(
      SUBJECT,
      { mayCopyContent: true, sandboxVersion, trialsPerCase, params: {}, startedBy: "u" },
      t.deps,
    ).then((result) => (result.ok ? "ok" : result.reason));
  assert.equal(await start(), "no_cases");
  await t.addCase("one");
  assert.equal(await start(OTHER_PROJECT_ID), "not_found");
  t.setVersions([{ ...VERSION, status: "preparing" }]);
  assert.equal(await start(), "not_ready");
  assert.equal(await start(VERSION.id), "not_ready");
  t.setVersions([{ ...VERSION, id: OTHER_PROJECT_ID, status: "failed" }, VERSION]);
  assert.equal(await start(), "ok");
  t.deps.sandboxes.enabled = async () => false;
  assert.equal(await start(), "sandboxes_off");
});

const request = (body: unknown) =>
  new Request("http://x", { method: "POST", body: JSON.stringify(body) });

function keyDeps(t: Awaited<ReturnType<typeof setup>>, over: Partial<KeyDeps> = {}): KeyDeps {
  return {
    experiments: () => t.deps,
    advance: () => {},
    track: async () => {},
    publicUrl: (path) => `https://ratel.test${path}`,
    baseline: async () => null,
    offForAll: () => false,
    authenticate: async () =>
      ({ ok: true, projectId: PROJECT_ID, apiKeyId: "k1", policy: apiKeyPolicy(["*"]) }) as Awaited<
        ReturnType<KeyDeps["authenticate"]>
      >,
    enabled: async () => true,
    organizationIdOf: async () => ORGANIZATION_ID,
    ...over,
  };
}

test("a key starts an experiment and reads the counts, with no captured text", async () => {
  const t = await setup();
  await t.addCase("one");
  const advanced: string[] = [];
  const deps = keyDeps(t, { advance: ({ id }) => void advanced.push(id) });
  const response = await handleStartByKey(request({ sandboxVersion: "latest", trials: 2 }), deps);
  const body = await response.json();
  assert.equal(response.status, 201);
  assert.equal(
    body.url,
    `https://ratel.test/project/${PROJECT_ID}/evals/experiments/${body.experimentId}`,
  );
  assert.deepEqual(advanced, [body.experimentId]);
  const experiment = await t.deps.experiments.get(PROJECT_ID, body.experimentId);
  assert.ok(experiment);
  assert.equal(experiment.startedBy, "key:k1");
  await t.step(experiment);
  for (const run of t.runs.values()) t.end(run, {}, "captured answer");
  await t.step(experiment);
  const read = await handleGetByKey(body.experimentId, deps);
  const text = await read.text();
  const view = JSON.parse(text);
  assert.equal(view.state, "completed");
  assert.deepEqual(view.counts, { pass: 2, fail: 0, invalid: 0, open: 0 });
  assert.deepEqual(view.cases[0].counts, { pass: 2, fail: 0, invalid: 0, open: 0 });
  assert.equal(view.cases[0].trials.length, 2);
  assert.ok(!text.includes("captured answer"));
  const list = await (await handleListByKey(deps)).json();
  assert.equal(list.experiments[0].experimentId, body.experimentId);
});

test("a judge that did not see all says it in the stored reason and in the read of a key", async () => {
  const t = await setup();
  t.deps.judge.limits = { dailyBudgetUsd: async () => null };
  await t.addCase("one", {}, [], await t.evalWith("judged", [NO_REFUND, JUDGE]));
  const experiment = await t.start({ trialsPerCase: 1 });
  await t.step(experiment);
  for (const run of t.runs.values()) {
    t.end(run);
    const secret = `captured ${"x".repeat(200_000)}`;
    run.result?.toolCalls.push({ name: "search", arguments: {}, result: secret, source: "fake" });
  }
  await t.step(experiment);
  const [trial] = await t.trials(experiment.id);
  const judged = trial?.scorers.find(({ kind }) => kind === "judge");
  const sentence = /The judge did not see 100,\d{3} characters of the tool results\.$/;
  assert.match(judged?.reason ?? "", sentence);
  const text = await (await handleGetByKey(experiment.id, keyDeps(t))).text();
  const [check, judge] = JSON.parse(text).cases[0].trials[0].scorers;
  assert.match(judge.notSeen, sentence);
  assert.ok(!("notSeen" in check));
  assert.ok(!text.includes("captured"));
});

test("a suite run takes each eval of the sandbox, with the trials and the params of each eval", async () => {
  const t = await setup();
  const status = await t.evalOf("Status", { trials: 2, params: { model: "small", depth: 2 } });
  const other = await t.evalOf("Other sandbox", { sandboxName: "billing-agent" });
  await t.addCase("refund");
  await t.addCase("where is it", {}, [], status);
  await t.addCase("billing", {}, [], other);
  const experiment = await t.start({ trialsPerCase: undefined, params: { depth: 3 } });
  assert.deepEqual(
    experiment.evalVersions.map(({ name, trials, params }) => [name, trials, params]),
    [
      ["Refunds", 3, { depth: 3 }],
      ["Status", 2, { model: "small", depth: 3 }],
    ],
  );
  assert.deepEqual(experiment.params, { depth: 3 }, "the run keeps its own params");
  const trials = await t.trials(experiment.id);
  assert.equal(trials.length, 5);
  await t.step(experiment);
  // Postgres keeps the keys of jsonb in its own order.
  const sent = t.started.map(({ options }) => JSON.stringify(options.params)).sort();
  assert.deepEqual(sent, [
    '{"depth":3,"model":"small"}',
    '{"depth":3,"model":"small"}',
    '{"depth":3}',
    '{"depth":3}',
    '{"depth":3}',
  ]);
  // The run's trials replace the trials of each eval.
  const again = await t.start({ trialsPerCase: 1 });
  assert.equal((await t.trials(again.id)).length, 2);
});

test("one eval runs alone by name. An unknown eval, another sandbox and an eval that cannot run are refused", async () => {
  const t = await setup();
  const status = await t.evalOf("Status", { trials: 1 });
  const advisory = await t.evalWith("Advisory", [{ ...JUDGE, gating: false }]);
  const other = await t.evalOf("Other sandbox", { sandboxName: "billing-agent" });
  await t.addCase("refund");
  await t.addCase("where is it", {}, [], status);
  await t.addCase("polite", {}, [], advisory);
  await t.addCase("billing", {}, [], other);
  const alone = await t.start({ evals: ["Status"], trialsPerCase: undefined });
  assert.deepEqual(
    alone.evalVersions.map(({ name }) => name),
    ["Status"],
  );
  assert.deepEqual(
    alone.caseVersions.map(({ name }) => name),
    ["where is it"],
  );
  const refusal = async (evals: string[]) => {
    const result = await startExperiment(
      SUBJECT,
      { mayCopyContent: true, sandboxVersion: "latest", params: {}, startedBy: "u", evals },
      t.deps,
    );
    assert.ok(!result.ok);
    return [result.reason, result.message];
  };
  assert.deepEqual(await refusal(["Nope"]), ["not_found", 'There is no eval named "Nope".']);
  // `latest` is the newest ready version of the sandbox of the eval, and billing-agent has none.
  assert.deepEqual(await refusal(["Other sandbox"]), [
    "not_ready",
    "No version of the sandbox billing-agent is ready. Push one first.",
  ]);
  const [reason, message] = await refusal(["Status", "Advisory"]);
  assert.equal(reason, "no_cases");
  assert.match(message ?? "", /Advisory.*gating/);
  // The suite leaves out the eval with no gating scorer and the eval of another sandbox.
  const suite = await t.start({ trialsPerCase: undefined });
  assert.deepEqual(
    suite.evalVersions.map(({ name }) => name),
    ["Refunds", "Status"],
  );
});

test("latest is the newest ready version of the sandbox of the run, never of another sandbox", async () => {
  const t = await setup();
  // The project has two sandboxes. The newest version is of command-demo, which has no param model.
  const command: SandboxVersionSummary = {
    ...VERSION,
    id: "88888888-8888-4888-8888-888888888888",
    sandboxId: "99999999-9999-4999-8999-999999999999",
    name: "command-demo",
    params: [],
  };
  t.setVersions([command, VERSION]);
  const support = await t.evalOf("Support", {
    sandboxName: "support-demo",
    params: { model: "m" },
  });
  const commands = await t.evalOf("Commands", { sandboxName: "command-demo" });
  await t.addCase("refund", {}, [], support);
  await t.addCase("list", {}, [], commands);
  // The CLI gives the sandbox of its ratel.yaml, and the params that ratel.yaml declares.
  const suite = await t.start({ sandbox: "support-demo", params: { model: "m" } });
  assert.equal(suite.sandboxVersionId, VERSION.id);
  assert.deepEqual(
    suite.evalVersions.map(({ name }) => name),
    ["Support"],
  );
  // With no sandbox, the evals named give it.
  const named = await t.start({ evals: ["Support"] });
  assert.equal(named.sandboxVersionId, VERSION.id);
  const other = await t.start({ evals: ["Commands"] });
  assert.equal(other.sandboxVersionId, command.id);
  // Evals of two sandboxes do not run in one experiment.
  const mixed = await startExperiment(
    SUBJECT,
    {
      mayCopyContent: true,
      sandboxVersion: "latest",
      params: {},
      startedBy: "u",
      evals: ["Support", "Commands"],
    },
    t.deps,
  );
  assert.deepEqual(mixed.ok ? null : [mixed.reason, mixed.message], [
    "wrong_sandbox",
    "The evals run on more than one sandbox (command-demo, support-demo). Run the evals of one sandbox at a time.",
  ]);
  // A version id of another sandbox is refused.
  const wrong = await startExperiment(
    SUBJECT,
    {
      mayCopyContent: true,
      sandboxVersion: command.id,
      sandbox: "support-demo",
      params: {},
      startedBy: "u",
    },
    t.deps,
  );
  assert.deepEqual(wrong.ok ? null : [wrong.reason, wrong.message], [
    "wrong_sandbox",
    "The version is of the sandbox command-demo, not of support-demo.",
  ]);
  // A sandbox with no ready version.
  const none = await startExperiment(
    SUBJECT,
    { mayCopyContent: true, sandboxVersion: "latest", sandbox: "nope", params: {}, startedBy: "u" },
    t.deps,
  );
  assert.deepEqual(none.ok ? null : [none.reason, none.message], [
    "not_ready",
    "No version of the sandbox nope is ready. Push one first.",
  ]);
  // A key gives the sandbox in the body.
  const response = await handleStartByKey(
    request({ sandboxVersion: "latest", sandbox: "support-demo", params: { model: "m" } }),
    keyDeps(t),
  );
  assert.equal(response.status, 201);
  const started = await t.deps.experiments.get(PROJECT_ID, (await response.json()).experimentId);
  assert.equal(started?.sandboxVersionId, VERSION.id);
});

test("a key runs one eval, and the read of the run has each eval with its score and its delta", async () => {
  const t = await setup();
  const status = await t.evalOf("Status", { trials: 2 });
  await t.addCase("refund");
  await t.addCase("where is it", {}, [], status);
  const finish = async (experimentId: string, output: string) => {
    const experiment = await t.deps.experiments.get(PROJECT_ID, experimentId);
    assert.ok(experiment);
    await t.step(experiment);
    for (const run of t.runs.values()) if (run.status === "running") t.end(run, {}, output);
    await t.step(experiment);
    return experiment;
  };
  const first = await t.start({ trialsPerCase: undefined });
  await finish(first.id, "No.");
  const done = await t.deps.experiments.get(PROJECT_ID, first.id);
  assert.ok(done);
  const baseline = { experiment: done, trials: await t.trials(first.id) };
  const deps = keyDeps(t, { baseline: async () => baseline });
  const response = await handleStartByKey(
    request({ sandboxVersion: "latest", evals: ["Status"] }),
    deps,
  );
  const body = await response.json();
  assert.equal(response.status, 201);
  await finish(body.experimentId, "No.");
  const view = await (await handleGetByKey(body.experimentId, deps)).json();
  assert.equal(view.baselineId, first.id);
  assert.deepEqual(
    view.evals.map(({ name, cases, counts, score, delta }: Record<string, unknown>) => [
      name,
      cases,
      counts,
      score,
      delta,
    ]),
    [
      [
        "Status",
        1,
        { pass: 2, fail: 0, invalid: 0, open: 0 },
        1,
        { score: 0, scorers: [{ scorerId: "no-refund", delta: 0 }] },
      ],
    ],
  );
  assert.equal(view.evals[0].deltaRefusal, null);
  assert.equal(view.verdict.ok, true);
  assert.equal(view.verdict.verdict, "unchanged");
  const firstView = await (await handleGetByKey(first.id, deps)).json();
  assert.deepEqual(
    firstView.evals.map(({ name }: { name: string }) => name),
    ["Refunds", "Status"],
  );
  assert.equal(firstView.baselineId, null, "a run is not compared with itself");
});

test("a wrong body is refused, and a refusal has its reason", async () => {
  const t = await setup();
  const deps = keyDeps(t);
  for (const body of [null, {}, { sandboxVersion: "x" }, { sandboxVersion: "latest", trials: 0 }]) {
    assert.equal((await handleStartByKey(request(body), deps)).status, 400);
  }
  const response = await handleStartByKey(request({ sandboxVersion: "latest" }), deps);
  assert.deepEqual([response.status, (await response.json()).error], [409, "no_cases"]);
});

/** The real key check over fake keys. */
function authenticate(scope: ApiKeyScope, key: { projectId: string; scopes: string[] }) {
  return () =>
    resolveProjectFromBearer(
      new Request("http://x", { headers: { authorization: "Bearer rtl_key" } }),
      scope,
      {
        isDbConfigured: () => true,
        hashApiKey: (plaintext) => plaintext,
        findActiveApiKeyByHash: async () => ({
          id: "99999999-9999-4999-8999-999999999999",
          keyPrefix: "rtl",
          rateLimitPerMinute: null,
          ...key,
        }),
        touchApiKey: async () => {},
      },
    );
}

test("a key with no scope gets 403, and a key of another project gets no data", async () => {
  const t = await setup();
  await t.addCase("one");
  const experiment = await t.start();
  const START = BEARER_ROUTE_SCOPES["POST /api/v1/evals/experiments"];
  const READ = BEARER_ROUTE_SCOPES["GET /api/v1/evals/experiments/[experimentId]"];
  const post = (scopes: string[]) =>
    handleStartByKey(
      request({ sandboxVersion: "latest" }),
      keyDeps(t, { authenticate: authenticate(START, { projectId: PROJECT_ID, scopes }) }),
    );
  const read = (scopes: string[], projectId = PROJECT_ID) =>
    handleGetByKey(
      experiment.id,
      keyDeps(t, { authenticate: authenticate(READ, { projectId, scopes }) }),
    );
  assert.equal((await post(["evals:read", "sandboxes:write"])).status, 403);
  assert.equal((await post(["evals:write"])).status, 201);
  assert.equal((await read(["evals:write"])).status, 403);
  assert.equal((await read(["evals:read"])).status, 200);
  assert.equal((await read(["*"], OTHER_PROJECT_ID)).status, 404);
  const other = authenticate(READ, { projectId: OTHER_PROJECT_ID, scopes: ["*"] });
  const list = await handleListByKey(keyDeps(t, { authenticate: other }));
  assert.deepEqual((await list.json()).experiments, []);
  assert.equal((await handleGetByKey("nope", keyDeps(t))).status, 404);
});

test("with the flag off the routes answer 404", async () => {
  const t = await setup();
  for (const off of [{ offForAll: () => true }, { enabled: async () => false }]) {
    const deps = keyDeps(t, off);
    assert.equal((await handleStartByKey(request({}), deps)).status, 404);
    assert.equal((await handleGetByKey(VERSION.id, deps)).status, 404);
    assert.equal((await handleListByKey(deps)).status, 404);
  }
});

test("a member starts an experiment, and a support session cannot", async () => {
  const t = await setup();
  await t.addCase("one");
  const deps = (over: Partial<ConsoleDeps> = {}): ConsoleDeps => ({
    ...keyDeps(t),
    getSession: async () => ({ user: { id: "u1", externalId: "user_1" } }),
    findProjectScope: async (projectId) => ({
      project: { id: projectId },
      organization: { id: ORGANIZATION_ID },
      role: "member",
    }),
    enabled: async () => true,
    isRestricted: async () => false,
    ...over,
  });
  const post = (d: ConsoleDeps) =>
    handleStartByMember(request({ sandboxVersion: VERSION.id }), PROJECT_ID, d);
  const response = await post(deps());
  assert.equal(response.status, 201);
  const { experimentId } = await response.json();
  const experiment = await t.deps.experiments.get(PROJECT_ID, experimentId);
  assert.deepEqual([experiment?.startedBy, experiment?.trialsPerCase], ["user_1", 3]);
  assert.equal((await post(deps({ isRestricted: async () => true }))).status, 403);
  assert.equal((await post(deps({ enabled: async () => false }))).status, 404);
  assert.equal((await t.table("eval_experiments")).length, 1);
});

test("the drain gives each project a turn, and a project has a limit of running experiments", async () => {
  const t = await setup();
  await t.addCase("one");
  for (let n = 0; n < MAX_RUNNING_EXPERIMENTS; n += 1) await t.start({ trialsPerCase: 1 });
  const more = await startExperiment(
    SUBJECT,
    {
      mayCopyContent: true,
      sandboxVersion: "latest",
      trialsPerCase: 1,
      params: {},
      startedBy: "u",
    },
    t.deps,
  );
  assert.ok(!more.ok && more.reason === "too_many_running");
  // `listRunning` mixes with `random()`. The seed makes each run of this test read the same pages.
  await t.client.query("select setseed(0.5)");
  const seen = new Set<string>();
  for (let n = 0; n < 60; n += 1) {
    const page = await t.deps.experiments.listRunning(2);
    for (const { id } of page) seen.add(id);
  }
  assert.equal(seen.size, MAX_RUNNING_EXPERIMENTS, "no experiment waits for an older one");
});

test("with the evals flag off no trial starts", async () => {
  const t = await setup();
  await t.addCase("one");
  const experiment = await t.start();
  t.deps.sandboxes.enabled = async () => false;
  assert.equal((await t.step(experiment)).started, 0);
  assert.equal(t.started.length, 0);
  t.deps.sandboxes.enabled = async () => true;
  assert.equal((await t.step(experiment)).started, 3);
});

test("a step ends at its deadline, and the next one goes on", async () => {
  const t = await setup();
  await t.addCase("one");
  const experiment = await t.start({ trialsPerCase: 10 });
  await t.step(experiment);
  for (const run of t.runs.values()) t.end(run);
  const past = new Date(t.deps.now().getTime() - 1);
  const late = await advanceExperiment(experiment, t.deps, past);
  assert.deepEqual([late.finished, late.closed], [0, false]);
  assert.deepEqual([(await t.step(experiment)).finished], [10]);
});

test("the judges of a trial run at the same time", async () => {
  const t = await setup();
  const judges = [1, 2, 3].map((n) => ({ ...JUDGE, id: `j${n}` }));
  await t.addCase("one", {}, [], await t.evalWith("judged", [NO_REFUND, ...judges]));
  const experiment = await t.start({ trialsPerCase: 1 });
  await t.step(experiment);
  for (const run of t.runs.values()) t.end(run);
  let open = 0;
  let most = 0;
  const judge = await t.deps.judge.judge.judgeFor(SUBJECT);
  assert.ok(judge);
  t.deps.judge.judge = {
    judgeFor: async () => ({
      ...judge,
      ask: async (request) => {
        open += 1;
        most = Math.max(most, open);
        await new Promise((done) => setTimeout(done, 20));
        open -= 1;
        return judge.ask(request);
      },
    }),
  };
  await t.step(experiment);
  assert.equal(most, 3);
});

/** A run of `cases` judged trials that ended, with as many that wait. `onJudge` runs when the judge of a trial starts. */
async function judgedRun(cases: number, onJudge: () => Promise<void> | void) {
  const t = await setup();
  const evalId = await t.evalWith("judged", [NO_REFUND, JUDGE]);
  for (let n = 0; n < cases; n += 1) await t.addCase(`case ${n}`, {}, [], evalId);
  const experiment = await t.start({ trialsPerCase: 2 });
  t.setRefuse((n) =>
    n < cases ? null : { ok: false, reason: "vm_busy", message: "The VM has no place." },
  );
  await t.step(experiment);
  assert.equal(t.runs.size, cases);
  for (const run of t.runs.values()) t.end(run, { startedAt: t.deps.now() });
  t.setRefuse(null);
  const { judgeFor } = t.deps.judge.judge;
  t.deps.judge.judge = {
    judgeFor: async (subject) => {
      await onJudge();
      return judgeFor(subject);
    },
  };
  const states = async () => {
    const counts: Record<string, number> = {};
    for (const { state } of await t.trials(experiment.id)) counts[state] = (counts[state] ?? 0) + 1;
    return counts;
  };
  return { ...t, experiment, states };
}

test("a step starts the next trials before its judges answer", async () => {
  const runsAtJudge: number[] = [];
  const t = await judgedRun(4, () => void runsAtJudge.push(t.runs.size));
  assert.deepEqual(await t.step(t.experiment), { started: 4, finished: 4, closed: false });
  assert.deepEqual(runsAtJudge, [8, 8, 8, 8]);
});

test("a process that stops in its judges leaves at most 5 claims, and each trial gets its score later", async () => {
  const asked = Promise.withResolvers<void>();
  let stopped = true;
  let judges = 0;
  const t = await judgedRun(8, () => {
    judges += 1;
    if (judges === 5) asked.resolve();
    if (stopped) return new Promise(() => {});
  });
  void t.step(t.experiment);
  await asked.promise;
  assert.deepEqual(await t.states(), { scoring: 5, running: 11 });
  stopped = false;
  assert.equal((await t.step(t.experiment)).finished, 3, "the trials with no claim");
  t.pass(CLAIM_STOPPED_MS + 1000);
  assert.equal((await t.step(t.experiment)).finished, 5);
  assert.deepEqual(await t.states(), { done: 8, running: 8 });
  assert.equal(judges, 13);
});

test("a step that gets late in its starts scores the trials it claimed, and leaves the others", async () => {
  const t = await judgedRun(8, () => {});
  const deadline = new Date(t.deps.now().getTime() + 1000);
  t.setRefuse(() => {
    t.pass(2000);
    return null;
  });
  const late = await advanceExperiment(t.experiment, t.deps, deadline);
  assert.equal(late.finished, 5);
  assert.deepEqual(await t.states(), { done: 5, running: 11 });
  assert.equal((await t.step(t.experiment)).finished, 3);
});

test("a step that is late at its start scores no trial and starts none", async () => {
  const t = await judgedRun(4, () => {});
  const past = new Date(t.deps.now().getTime() - 1);
  const late = await advanceExperiment(t.experiment, t.deps, past);
  assert.deepEqual(late, { started: 0, finished: 0, closed: false });
});

test("a step whose starts fail scores the trials that it claimed", async () => {
  const t = await judgedRun(4, () => {});
  t.deps.sandboxes.enabled = async () => {
    throw new Error("down");
  };
  await assert.rejects(t.step(t.experiment), /down/);
  assert.deepEqual(await t.states(), { done: 4, pending: 4 });
});

test("two processes score each judged trial one time", async () => {
  let judges = 0;
  const t = await judgedRun(8, () => {
    judges += 1;
  });
  const steps = await Promise.all([t.step(t.experiment), t.step(t.experiment)]);
  assert.equal(judges, 8);
  assert.equal(steps[0].finished + steps[1].finished, 8);
  assert.equal(t.runs.size, 16);
});

test("the starts of a step see a trial that got no VM, before the judges answer", async () => {
  const runsAtJudge: number[] = [];
  const t = await judgedRun(4, () => void runsAtJudge.push(t.runs.size));
  const [first] = t.runs.values();
  assert.ok(first);
  const failed = { status: "infra_error", notStarted: true, reason: "The service is down." };
  Object.assign(first, failed, { startedAt: null, finishedAt: t.deps.now(), result: null });
  assert.deepEqual(await t.step(t.experiment), { started: 0, finished: 3, closed: false });
  assert.deepEqual(runsAtJudge, [4, 4, 4]);
});

test("in an outage, a trial whose agent did not start in its VM does not show that the provider works", async () => {
  const t = await judgedRun(1, () => {});
  const at = t.deps.now();
  const failedAt = new Date(at.getTime() - 1);
  await t.deps.experiments.setOutage(t.experiment.id, null, { failures: 1, failedAt });
  const failed = { status: "infra_error", notStarted: true, reason: "The service is down." };
  for (const run of t.runs.values()) Object.assign(run, failed, { startedAt: at, finishedAt: at });
  assert.equal((await t.step(t.experiment)).started, 0);
});

test("after an outage, a trial that ended shows that the provider works: the next trials start at once", async () => {
  const runsAtJudge: number[] = [];
  const t = await judgedRun(4, () => void runsAtJudge.push(t.runs.size));
  const failedAt = new Date(t.deps.now().getTime() - 1);
  await t.deps.experiments.setOutage(t.experiment.id, null, { failures: 1, failedAt });
  assert.equal((await t.step(t.experiment)).started, 4);
  assert.deepEqual(runsAtJudge, [8, 8, 8, 8]);
  assert.equal(await t.deps.experiments.outageOf(t.experiment.id), null);
});

test("the experiments of a project share the open trials", async () => {
  const t = await setup();
  for (let n = 0; n < 5; n += 1) await t.addCase(`case ${n}`);
  const first = await t.start();
  const second = await t.start();
  assert.equal((await t.step(first)).started, 15);
  assert.equal((await t.step(second)).started, OPEN_TRIALS - 15);
});

test("the read of a key does not load the outputs", async () => {
  const t = await setup();
  await t.addCase("one");
  const experiment = await t.start();
  await t.step(experiment);
  for (const run of t.runs.values()) t.end(run);
  await t.step(experiment);
  const trials = await t.deps.experiments.trials(experiment.id);
  assert.ok(trials.every((trial) => !("output" in trial) && !("toolCalls" in trial)));
  const [first] = trials;
  assert.ok(first);
  const evidence = await t.deps.experiments.trialEvidence(PROJECT_ID, first.id);
  assert.deepEqual(evidence, { output: "No.", toolCalls: [] });
  assert.equal(await t.deps.experiments.trialEvidence(OTHER_PROJECT_ID, first.id), null);
});

test("the grid reads a cut output of each trial and the case versions of an experiment", async () => {
  const t = await setup();
  const made = await t.addCase("one", { expectedOutput: "Yes." });
  const experiment = await t.start({ trialsPerCase: 2 });
  await t.step(experiment);
  const [first, second] = [...t.runs.values()];
  assert.ok(first && second);
  t.end(first, {}, "x".repeat(50));
  t.end(second, {}, { reply: "ok" });
  await t.step(experiment);
  const previews = await t.deps.experiments.outputPreviews(experiment.id, 20);
  const texts = [...previews.values()].sort();
  assert.deepEqual(texts, ["x".repeat(20), '{"reply": "ok"}'].sort());
  const versions = await t.deps.experiments.caseVersions([made.versions[0]?.id ?? ""]);
  assert.equal(versions.length, 1);
  assert.equal(versions[0]?.expectedOutput, "Yes.");
  assert.deepEqual(await t.deps.experiments.caseVersions([]), []);
});

test("a run that started stays linked when the trial did not become running", async () => {
  const t = await setup();
  await t.addCase("one");
  const experiment = await t.start({ trialsPerCase: 1 });
  t.deps.experiments = {
    ...t.deps.experiments,
    markRunning: async () => {
      throw new Error("down");
    },
  };
  await t.step(experiment);
  const [trial] = await t.deps.experiments.trials(experiment.id);
  assert.equal(trial?.result, "invalid");
  assert.equal(trial?.sandboxRunId, [...t.runs.keys()][0]);
});

test("a start that became running is not ended as interrupted", async () => {
  const t = await setup();
  await t.addCase("one");
  const experiment = await t.start({ trialsPerCase: 1 });
  const { experiments } = t.deps;
  const [claimed] = await experiments.claimStarts(experiment, 1, t.deps.now());
  assert.ok(claimed);
  await experiments.markRunning(claimed.id, VERSION.id);
  const late = new Date(t.deps.now().getTime() + 1e9);
  const ended = await experiments.endStoppedStarts(experiment.id, late, {
    ...unscored("invalid", "The start was interrupted."),
  });
  assert.equal(ended, 0);
  assert.equal((await experiments.trials(experiment.id))[0]?.state, "running");
});

test("params that are too deep are refused, not a server error", async () => {
  const t = await setup();
  await t.addCase("a");
  const deps = keyDeps(t);
  const body = `{"sandboxVersion":"latest","params":{"a":${"[".repeat(20_000)}${"]".repeat(20_000)}}}`;
  const response = await handleStartByKey(new Request("http://x", { method: "POST", body }), deps);
  assert.equal(response.status, 400);
});

test("a trial that the concurrency limit refused waits for the next step", async () => {
  const t = await setup();
  await t.addCase("a");
  const experiment = await t.start({ trialsPerCase: 3 });
  const full = (max: number) => ({
    ok: false as const,
    reason: "limit_reached" as const,
    limit: "sandbox_concurrent_instances" as const,
    max,
    current: max,
    message: "full",
  });
  t.setRefuse((n) => (n === 0 ? null : full(1)));
  await t.step(experiment);
  assert.deepEqual((await t.trials(experiment.id)).map(({ state }) => state).sort(), [
    "pending",
    "pending",
    "running",
  ]);
  t.setRefuse(null);
  for (let round = 0; round < 3; round += 1) {
    for (const run of t.runs.values()) if (run.status === "running") t.end(run);
    await t.step(experiment);
  }
  assert.deepEqual(countTrials(await t.trials(experiment.id)), {
    pass: 3,
    fail: 0,
    invalid: 0,
    open: 0,
  });

  // A limit of zero gives no place to wait for.
  const none = await t.start({ trialsPerCase: 1 });
  t.setRefuse(() => full(0));
  await t.step(none);
  assert.equal((await t.trials(none.id))[0]?.result, "invalid");
});

test("a run that waits for a VM start budget tries one start in each step, and its next trials wait together", async () => {
  const t = await setup();
  await t.addCase("a");
  const experiment = await t.start({ trialsPerCase: 10 });
  t.setRefuse(() => ({
    ok: false,
    reason: "limit_reached",
    limit: "sandbox_account_vm_starts_per_minute",
    max: 1,
    current: 1,
    message: "later",
  }));
  for (let step = 1; step <= 3; step += 1) {
    await t.step(experiment);
    assert.equal(t.started.length, step);
    t.pass(3_000);
  }
  t.pass(MAX_START_WAIT_MS);
  // Each step ends the trials that waited too long. None waits for the one before it.
  for (let step = 0; step < 5; step += 1) await t.step(experiment);
  assert.deepEqual(countTrials(await t.trials(experiment.id)), {
    pass: 0,
    fail: 0,
    invalid: 10,
    open: 0,
  });
});

test("a member reads the output of a trace row only when the project lets Ratel read captured text", async () => {
  const t = await setup();
  const fromTurn = await t.cases.create({
    projectId: PROJECT_ID,
    evalId: (await t.evals.list(PROJECT_ID))[0]?.id ?? "",
    name: "from a turn",
    labels: [],
    content: content(),
    createdBy: "user_1",
    source: { turnId: "a1111111-1111-4111-8111-111111111111", output: "ok" },
  });
  assert.ok(typeof fromTurn === "object");
  await t.addCase("typed");
  const experiment = await t.start({ trialsPerCase: 1 });
  await t.step(experiment);
  for (const run of t.runs.values()) t.end(run, {}, "captured answer");
  await t.step(experiment);
  const trials = await t.deps.experiments.trials(experiment.id);
  const byName = new Map(
    experiment.caseVersions.map(({ versionId, name }) => [
      name,
      trials.find((trial) => trial.caseVersionId === versionId)?.id ?? "",
    ]),
  );
  const deps = (optIn: boolean): ConsoleDeps => ({
    ...keyDeps(t),
    experiments: () => ({
      ...t.deps,
      traces: { ...t.deps.traces, readContent: async () => optIn },
    }),
    getSession: async () => ({ user: { id: "u1", externalId: "user_1" } }),
    findProjectScope: async (projectId) => ({
      project: { id: projectId },
      organization: { id: ORGANIZATION_ID },
      role: "member",
    }),
    enabled: async () => true,
    isRestricted: async () => false,
  });
  const read = async (name: string, optIn: boolean) =>
    (await handleTrialEvidence(PROJECT_ID, byName.get(name) ?? "", deps(optIn))).json();
  assert.deepEqual(await read("from a turn", false), {
    output: null,
    toolCalls: [],
    contentWithheld: true,
  });
  assert.deepEqual(await read("from a turn", true), { output: "captured answer", toolCalls: [] });
  // A typed row is not captured text: it shows with the opt-in off.
  assert.deepEqual(await read("typed", false), { output: "captured answer", toolCalls: [] });
});

test("no ready version: a newest version that failed with unset secrets names them and links the Secrets page", async () => {
  const t = await setup();
  await t.addCase("refund");
  t.setVersions([{ ...VERSION, status: "failed" }]);
  t.deps.sandboxes.missingSecrets = async () => ["AI_GATEWAY_API_KEY", "FAL_KEY"];
  const refused = await startExperiment(
    SUBJECT,
    {
      mayCopyContent: true,
      sandboxVersion: "latest",
      sandbox: "support-demo",
      params: {},
      startedBy: "u",
    },
    t.deps,
  );
  assert.deepEqual(refused.ok ? null : refused, {
    ok: false,
    reason: "not_ready",
    message:
      "No version of the sandbox support-demo is ready: its newest version failed, and these secrets are not set: AI_GATEWAY_API_KEY, FAL_KEY. Set them in the Secrets section of the sandbox, then push again.",
    sandbox: "support-demo",
    secrets: ["AI_GATEWAY_API_KEY", "FAL_KEY"],
  });
  // A key (`ratel eval run`) gets the names and the link to the Secrets section, never a value.
  const response = await handleStartByKey(
    request({ sandboxVersion: "latest", sandbox: "support-demo" }),
    keyDeps(t),
  );
  assert.equal(response.status, 409);
  const link = `https://ratel.test/project/${PROJECT_ID}/sandboxes/support-demo/secrets`;
  assert.deepEqual(await response.json(), {
    error: "not_ready",
    message: `${refused.ok ? "" : refused.message} Secrets: ${link}`,
    consoleUrl: link,
    sandbox: "support-demo",
    secrets: ["AI_GATEWAY_API_KEY", "FAL_KEY"],
  });
  // With every secret set, the failed version is not the reason: a push is.
  t.deps.sandboxes.missingSecrets = async () => [];
  const push = await handleStartByKey(
    request({ sandboxVersion: "latest", sandbox: "support-demo" }),
    keyDeps(t),
  );
  assert.deepEqual(await push.json(), {
    error: "not_ready",
    message: "No version of the sandbox support-demo is ready. Push one first.",
  });
});
