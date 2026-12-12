import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeProblems } from "./analyze";
import { benchSession, runSummary, seeded } from "./bench/builder";
import {
  detectModelRoute,
  meanUpper,
  modelRunShare,
  ROUTE_RATE_MARGIN,
  rateUpper,
  runModel,
} from "./model-route";
import { measureTarget, parseTargetSpec } from "./target";
import { TEST_T0 } from "./testing";
import { buildTimelines } from "./timeline";
import type { ProblemEventRow, RunSummary } from "./types";

/**
 * A cheaper model does the same task: said only where the task's runs on the
 * two models are the same work, the cheaper one costs a fifth less or more,
 * and it is no worse on what the traces show of a run's result. Few runs, a
 * switch, other work or a worse result say nothing.
 */

const DAY = 86_400_000;
const LARGE = "large-model";
const LIGHT = "light-model";
const CALL_USD: Record<string, number> = { [LARGE]: 0.012, [LIGHT]: 0.003, "mid-model": 0.006 };

interface Shape {
  model: string;
  /** What one model call costs; null for a model with no price. */
  callUsd?: number | null;
  input?: number;
  /** Model calls the run makes. */
  steps?: number;
  failed?: boolean;
  noAnswer?: boolean;
  toolError?: boolean;
  segment?: string;
  task?: string | null;
  /** Half of the run's tokens go to another model. */
  mixed?: boolean;
}

/** `n` runs over ten days, one a session, each shaped by `shape`. */
function project(n: number, shape: (k: number) => Shape) {
  const rows: ProblemEventRow[] = [];
  const runs: RunSummary[] = [];
  for (let k = 0; k < n; k += 1) {
    const one = shape(k);
    const traceId = `run-${k}`;
    const s = benchSession(
      `session-${k}`,
      TEST_T0 + Math.floor((k / n) * 10 * DAY),
      one.segment ?? null,
    ).run(traceId);
    const usd = one.callUsd === undefined ? CALL_USD[one.model] : one.callUsd;
    const call = (finishReason: string, output?: number) =>
      s.model({
        model: one.model,
        input: one.input ?? 2_000,
        finishReason,
        ...(usd === null || usd === undefined ? {} : { costUsd: usd }),
        ...(output === undefined ? {} : { output }),
      });
    call("tool_calls");
    s.call("list").call("read");
    for (let step = 2; step < (one.steps ?? 3); step += 1) call("tool_calls").call("read");
    if (one.toolError) s.call("write", { error: "boom" });
    if (one.mixed) s.model({ model: "another-model", input: 9_000, costUsd: 0.01 });
    if (one.noAnswer) call("aborted", 0);
    else call("stop");
    rows.push(...s.rows);
    runs.push(
      runSummary(
        traceId,
        s.rows,
        one.failed ?? false,
        undefined,
        one.task === null ? undefined : (one.task ?? "task-a"),
      ),
    );
  }
  return { rows, runs, timelines: buildTimelines(rows) };
}

/** Every other run on the cheaper model, shaped further by `over`. */
const split = (n: number, over: (k: number, cheap: boolean) => Partial<Shape> = () => ({})) =>
  project(n, (k) => ({ model: k % 2 ? LIGHT : LARGE, ...over(k, k % 2 === 1) }));
const found = (p: ReturnType<typeof project>) => detectModelRoute(p.runs, p.timelines);
const keys = (p: ReturnType<typeof project>) => [...found(p).facts.keys()];
const SUBJECT = `costlier_model:task-a|${LARGE}`;

test("one task on two models, the cheaper one no worse: listed with both sides' runs, cost and outcomes", () => {
  const p = split(240);
  const facts = found(p).facts.get(SUBJECT)!;
  assert.deepEqual(
    {
      task: facts.task,
      taskTools: facts.taskTools,
      taskRuns: facts.taskRuns,
      mixedRuns: facts.mixedRuns,
      model: facts.model,
      cheaperModel: facts.cheaperModel,
      modelRuns: facts.modelRuns,
      cheaperRuns: facts.cheaperRuns,
      costPerRun: facts.costPerRun,
      cheaperCostPerRun: facts.cheaperCostPerRun,
      savingShare: facts.savingShare,
      savingUsd: facts.savingUsd,
      failedRuns: facts.failedRuns,
      cheaperFailedRuns: facts.cheaperFailedRuns,
      noAnswerRuns: facts.noAnswerRuns,
      cheaperNoAnswerRuns: facts.cheaperNoAnswerRuns,
      toolErrorsPerRun: facts.toolErrorsPerRun,
      stepsPerRun: facts.stepsPerRun,
      cheaperStepsPerRun: facts.cheaperStepsPerRun,
      firstInputTokens: facts.firstInputTokens,
      modelShare: facts.modelShare,
      modelShareWithout: facts.modelShareWithout,
    },
    {
      task: "task-a",
      taskTools: "list, read",
      taskRuns: 240,
      mixedRuns: 0,
      model: LARGE,
      cheaperModel: LIGHT,
      modelRuns: 120,
      cheaperRuns: 120,
      costPerRun: 0.036,
      cheaperCostPerRun: 0.009,
      savingShare: 0.75,
      savingUsd: 3.24,
      failedRuns: 0,
      cheaperFailedRuns: 0,
      noAnswerRuns: 0,
      cheaperNoAnswerRuns: 0,
      toolErrorsPerRun: 0,
      stepsPerRun: 3,
      cheaperStepsPerRun: 3,
      firstInputTokens: 2_000,
      modelShare: 0.5,
      modelShareWithout: 0,
    },
  );
  // One occurrence a run on the costlier model, with what the run cost.
  const instances = found(p).instances;
  assert.equal(instances.length, 120);
  assert.ok(
    instances.every(
      (one) => one.kind === "costlier_model" && Math.abs((one.costUsd ?? 0) - 0.036) < 1e-9,
    ),
  );
  // Nothing is said about the cheaper model's own runs.
  assert.deepEqual(keys(p), [SUBJECT]);
});

test("the issue is listed with its evidence and its target, only where runs and evidence are read", () => {
  const p = split(240);
  const options = { windowMs: 14 * DAY, requireEvidence: true, runs: p.runs };
  const problem = analyzeProblems(p.rows, options).problems.find(
    (one) => one.kind === "costlier_model",
  )!;
  assert.deepEqual(
    [problem.id, problem.occurrences, problem.tier, problem.toolIds],
    [SUBJECT, 120, "supported", []],
  );
  assert.deepEqual(problem.evidence?.target, {
    measure: `Share of runs on ${LARGE}`,
    now: 0.5,
    goal: 0,
    unit: "share",
    spec: { read: "model_run_share", model: LARGE },
  });
  assert.match(problem.evidence!.control, /not how good its answer is\.$/);
  const without = (over: object) =>
    analyzeProblems(p.rows, { ...options, ...over }).problems.filter(
      (one) => one.kind === "costlier_model",
    ).length;
  assert.equal(without({ requireEvidence: false }), 0);
  assert.equal(without({ runs: undefined }), 0);
});

test("nothing is said where the cheaper model is worse on an outcome the traces show", () => {
  assert.deepEqual(keys(split(240)), [SUBJECT]);
  // One run in ten on the cheaper model fails, ends without an answer, or more of them hit a tool error.
  assert.deepEqual(keys(split(240, (k, cheap) => ({ failed: cheap && k % 20 === 1 }))), []);
  assert.deepEqual(keys(split(240, (k, cheap) => ({ noAnswer: cheap && k % 20 === 1 }))), []);
  assert.deepEqual(keys(split(240, (k, cheap) => ({ toolError: cheap && k % 6 === 1 }))), []);
  // It takes more model calls to get there: cheaper a run still, and not the same result.
  assert.deepEqual(keys(split(240, (_k, cheap) => ({ steps: cheap ? 5 : 3 }))), []);
  // The same failures on both sides are no worse.
  assert.deepEqual(keys(split(480, (k) => ({ failed: k % 40 < 2 }))), [SUBJECT]);
  // Worse on the costlier model is no worse on the cheaper one.
  assert.deepEqual(keys(split(240, (k, cheap) => ({ failed: !cheap && k % 20 === 0 }))), [SUBJECT]);
});

test("nothing is said where the two sets of runs are not shown to be the same work", () => {
  // The costlier model's runs start from twice the input: harder work may go to it on purpose.
  assert.deepEqual(keys(split(240, (_k, cheap) => ({ input: cheap ? 2_000 : 4_000 }))), []);
  assert.deepEqual(keys(split(240, (_k, cheap) => ({ input: cheap ? 2_000 : 2_600 }))), [SUBJECT]);
  // Two agents, one model each: not one task done two ways.
  assert.deepEqual(
    keys(split(240, (_k, cheap) => ({ segment: cheap ? "agent-b" : "agent-a" }))),
    [],
  );
  assert.deepEqual(keys(split(240, () => ({ segment: "agent-a" }))), [SUBJECT]);
  assert.equal(
    found(split(240, () => ({ segment: "agent-a" }))).facts.get(SUBJECT)!.segment,
    "agent-a",
  );
  // The task moved to the cheaper model half way: nothing ran side by side.
  assert.deepEqual(keys(project(240, (k) => ({ model: k >= 120 ? LIGHT : LARGE }))), []);
  // Runs with no task, and two tasks with one model each.
  assert.deepEqual(keys(split(240, () => ({ task: null }))), []);
  assert.deepEqual(keys(split(240, (_k, cheap) => ({ task: cheap ? "task-b" : "task-a" }))), []);
});

test("where runs send one model span a run, a run's steps and its start cannot be read: nothing is said", () => {
  const build = (perStep: boolean) => {
    const rows: ProblemEventRow[] = [];
    const runs: RunSummary[] = [];
    for (let k = 0; k < 240; k += 1) {
      const model = k % 2 ? LIGHT : LARGE;
      const traceId = `run-${k}`;
      const s = benchSession(`session-${k}`, TEST_T0 + Math.floor((k / 240) * 10 * DAY), null).run(
        traceId,
      );
      const usd = CALL_USD[model]!;
      if (perStep) s.model({ model, input: 2_000, finishReason: "tool_calls", costUsd: usd });
      s.call("list").call("read");
      // One span for the whole run: its tokens and cost are the run's.
      s.model({
        model,
        input: perStep ? 2_000 : 4_000,
        finishReason: "stop",
        costUsd: perStep ? usd : 2 * usd,
      });
      rows.push(...s.rows);
      runs.push(runSummary(traceId, s.rows, false, undefined, "task-a"));
    }
    return [...detectModelRoute(runs, buildTimelines(rows)).facts.keys()];
  };
  assert.deepEqual(build(false), []);
  // The same runs with a model call before the tool calls and one after are read.
  assert.deepEqual(build(true), [SUBJECT]);
});

test("few runs prove nothing: the range of each difference must be within its margin", () => {
  // Twelve runs on the cheaper model, then twenty and forty a side with no failure at all: too few to say "no worse".
  assert.deepEqual(keys(project(240, (k) => ({ model: k % 20 === 0 ? LIGHT : LARGE }))), []);
  assert.deepEqual(keys(split(40)), []);
  assert.deepEqual(keys(split(80)), []);
  assert.deepEqual(keys(split(120)), [SUBJECT]);
  // The upper end of a difference of rates: none of 20 against none of 20 could still be 10 points apart.
  assert.ok(rateUpper({ hit: 0, runs: 20 }, { hit: 0, runs: 20 }) > 0.1);
  assert.ok(rateUpper({ hit: 0, runs: 60 }, { hit: 0, runs: 60 }) < ROUTE_RATE_MARGIN);
  assert.ok(rateUpper({ hit: 12, runs: 120 }, { hit: 0, runs: 120 }) > 0.1);
  // A count that is rare in a run: none in few runs is not certainty either.
  const none = (n: number) => Array.from({ length: n }, () => 0);
  assert.ok(meanUpper(none(20), none(20), true) > 0.1);
  assert.ok(meanUpper(none(60), none(60), true) < 0.05);
  // Model calls a run: the runs' own spread.
  assert.ok(meanUpper([3, 3, 4, 3, 3, 4], [3, 4, 3, 3, 4, 3]) < 1);
  assert.ok(meanUpper([5, 5, 5, 5], [3, 3, 3, 3]) > 2);
});

test("a worse model is rarely accepted, and an equal one usually is", () => {
  const random = seeded(7);
  const draw = (rate: number, runs: number) => {
    let hit = 0;
    for (let i = 0; i < runs; i += 1) if (random() < rate) hit += 1;
    return { hit, runs };
  };
  const accepted = (cheapRate: number, costlyRate: number, runs: number) => {
    let ok = 0;
    for (let trial = 0; trial < 2_000; trial += 1)
      if (rateUpper(draw(cheapRate, runs), draw(costlyRate, runs)) <= ROUTE_RATE_MARGIN) ok += 1;
    return ok / 2_000;
  };
  // Eight points worse, three points over the margin: accepted in under 1 window in 100.
  assert.ok(accepted(0.1, 0.02, 150) < 0.01);
  // Worse by exactly the margin: accepted about as often as the 5% the range allows.
  assert.ok(accepted(0.07, 0.02, 150) < 0.08);
  // The same rate on both sides: accepted in most windows of 150 runs a side, and in few of 30.
  assert.ok(accepted(0.02, 0.02, 150) > 0.8);
  assert.ok(accepted(0.02, 0.02, 30) < 0.2);
});

test("cost: a fifth cheaper or more, measured on priced runs; a run that mixes models is left out", () => {
  // 8% cheaper is not worth a change.
  assert.deepEqual(keys(split(240, (_k, cheap) => ({ callUsd: cheap ? 0.011 : 0.012 }))), []);
  assert.deepEqual(keys(split(240, (_k, cheap) => ({ callUsd: cheap ? 0.009 : 0.012 }))), [
    SUBJECT,
  ]);
  // The same price a token, and runs a quarter smaller: a run costs less, the model does not.
  const perToken = (input: number) => ((input + 300) * 0.012) / 2_300;
  const smaller = split(240, (_k, cheap) => {
    const input = cheap ? 1_400 : 2_000;
    return { input, callUsd: perToken(input) };
  });
  assert.deepEqual(keys(smaller), []);
  // A token a quarter cheaper on runs of the same size is the model's saving: the smaller of the two is told.
  const priced = split(240, (_k, cheap) => ({ callUsd: cheap ? 0.009 : 0.012 }));
  assert.deepEqual(
    [
      found(priced).facts.get(SUBJECT)!.savingShare,
      found(priced).facts.get(SUBJECT)!.pricePerMTok,
      found(priced).facts.get(SUBJECT)!.cheaperPricePerMTok,
    ],
    [0.25, 5.2174, 3.913],
  );
  // A model with no price: what a run costs is not known.
  assert.deepEqual(keys(split(240, (_k, cheap) => ({ callUsd: cheap ? null : 0.012 }))), []);
  // Runs that send half their tokens to another model belong to neither side.
  const mixed = project(300, (k) =>
    k >= 240 ? { model: LARGE, mixed: true } : { model: k % 2 ? LIGHT : LARGE },
  );
  const facts = found(mixed).facts.get(SUBJECT)!;
  assert.deepEqual([facts.modelRuns, facts.cheaperRuns, facts.mixedRuns], [120, 120, 60]);
  const models = mixed.timelines.flatMap((timeline) => timeline.modelCalls);
  assert.equal(runModel(models.filter((call) => call.traceId === "run-0")), LARGE);
  assert.equal(runModel(models.filter((call) => call.traceId === "run-250")), null);
  assert.equal(runModel([]), null);
});

test("three models: each costlier one is set against the cheapest that is no worse", () => {
  const order = [LARGE, "mid-model", LIGHT];
  const three = project(360, (k) => ({ model: order[k % 3]! }));
  const facts = found(three).facts;
  assert.deepEqual([...facts.keys()].sort(), [SUBJECT, "costlier_model:task-a|mid-model"].sort());
  assert.equal(facts.get(SUBJECT)!.cheaperModel, LIGHT);
  assert.equal(facts.get("costlier_model:task-a|mid-model")!.cheaperModel, LIGHT);
  // The cheapest fails too often: the costliest is set against the one between them.
  const worse = project(360, (k) => ({
    model: order[k % 3]!,
    failed: k % 3 === 2 && k % 30 === 2,
  }));
  assert.deepEqual([...found(worse).facts.keys()], [SUBJECT]);
  assert.equal(found(worse).facts.get(SUBJECT)!.cheaperModel, "mid-model");
});

test("the share of runs on a model is read again from the timelines alone", () => {
  const p = split(240);
  assert.deepEqual(modelRunShare(p.timelines, LARGE), { value: 0.5, base: 240 });
  assert.deepEqual(modelRunShare(p.timelines, "no-such-model"), { value: 0, base: 240 });
  assert.equal(modelRunShare([], LARGE), null);
  const spec = { read: "model_run_share" as const, model: LARGE };
  assert.deepEqual(measureTarget(spec, p.timelines), { value: 0.5, base: 240 });
  assert.deepEqual(parseTargetSpec(JSON.parse(JSON.stringify(spec))), spec);
  assert.equal(parseTargetSpec({ read: "model_run_share" }), null);
});
