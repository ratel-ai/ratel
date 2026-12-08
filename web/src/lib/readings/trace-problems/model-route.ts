import { callsByRun, cutOffReader } from "./detect-run";
import type { WindowFindings } from "./detect-window";
import { roundUsd } from "./timeline";
import type {
  ModelCall,
  ProblemInstance,
  ProblemMetric,
  RunSummary,
  SessionTimeline,
  ToolCall,
} from "./types";

/**
 * A cheaper model does the same task (`costlier_model`). Read from the runs
 * whose task is known (`RunSummary.task`): where one task runs on two models
 * in the same window, and the cheaper one costs a fifth less a run or more and
 * is no worse on what the traces can show of a run's result, the runs on the
 * costlier model pay for nothing the traces can show.
 *
 * - The unit is a run whose model tokens are nearly all on one model
 *   (`SINGLE_MODEL_SHARE`); a run that mixes models is left out.
 * - Both models need enough such runs of the task, in both halves of the
 *   window, so one is not what the task ran on before a change.
 * - The two sets of runs must be the same work as far as the traces show: the
 *   first model call of a run reads about as much on both (`ROUTE_INPUT_FACTOR`),
 *   and they run in the same agent where the runs name one. Otherwise harder
 *   work may go to the costlier model on purpose, and nothing is said.
 * - "No worse" is read on four outcomes: the run failed, it ended without an
 *   answer, tool errors a run, model calls a run. For each, the upper end of
 *   the range of the difference (one-sided, 95%) must be within a set margin.
 *   Few runs give a wide range, so few runs prove nothing and nothing is said.
 * - The cost of a run is measured, from the priced model calls of the runs.
 *   The saving must be the model's: a token must cost a fifth less too. Runs
 *   that cost less only because they are smaller are no cheaper model. The
 *   saving stated is the smaller of the two: a run, and a token.
 *
 * The traces show how a run ended, not how good its answer was: the issue and
 * its fix say so. Where a task runs on one model, or the cheaper one is not
 * shown to be no worse, nothing is listed. Pure.
 */

/** The share of a run's model tokens on one model, at least, for the run to count as that model's. */
export const SINGLE_MODEL_SHARE = 0.9;
/** Runs of the task on each model, at least. */
export const ROUTE_MIN_RUNS = 20;
/** ...and in each half of the window. */
export const ROUTE_HALF_MIN_RUNS = 8;
/** The cheaper model's run costs at least this share less. */
export const ROUTE_MIN_SAVING_SHARE = 0.2;
/** The first model call of a run reads at most this many times as much on one model as on the other, at the median. */
export const ROUTE_INPUT_FACTOR = 1.5;
/** How much more often a run on the cheaper model may fail, or end without an answer, at the upper end of the range. */
export const ROUTE_RATE_MARGIN = 0.05;
/** How many more tool errors a run on the cheaper model may have, at the upper end of the range. */
export const ROUTE_ERRORS_MARGIN = 0.1;
/** How many more model calls a run on the cheaper model may take, as a share of the costlier model's, at the upper end of the range. */
export const ROUTE_STEPS_MARGIN_SHARE = 0.1;
/** ...and at least this many. */
const ROUTE_STEPS_MARGIN_MIN = 0.2;
/** The share of the runs with a tool call that send two model calls or more: under it, the runs send one span a run. */
export const ROUTE_STEPPED_SHARE = 0.8;
/** The margin on model calls a run, from the costlier model's mean. */
export const stepsMargin = (costlierSteps: number): number =>
  Math.max(ROUTE_STEPS_MARGIN_MIN, ROUTE_STEPS_MARGIN_SHARE * costlierSteps);
/** One-sided 95%. */
const Z = 1.645;

const round = (value: number, places = 4): number =>
  Math.round(value * 10 ** places) / 10 ** places;
const mean = (values: readonly number[]): number =>
  values.length > 0 ? values.reduce((total, n) => total + n, 0) / values.length : 0;
const variance = (values: readonly number[]): number => {
  if (values.length < 2) return 0;
  const m = mean(values);
  return values.reduce((total, n) => total + (n - m) ** 2, 0) / (values.length - 1);
};
const median = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** The upper end of the range of a difference of two rates (cheaper minus costlier), with one success and one failure added to each side so that no failures in few runs is not read as certainty. */
export function rateUpper(
  cheap: { hit: number; runs: number },
  costly: { hit: number; runs: number },
): number {
  const p = (side: { hit: number; runs: number }) => (side.hit + 1) / (side.runs + 2);
  const spread = (side: { hit: number; runs: number }) =>
    (p(side) * (1 - p(side))) / (side.runs + 2);
  return p(cheap) - p(costly) + Z * Math.sqrt(spread(cheap) + spread(costly));
}

/**
 * The upper end of the range of a difference of two means (cheaper minus
 * costlier). `rare`: the values count events that are rare in a run (tool
 * errors), whose spread is at least their mean, with one more event in the
 * runs, so that none in few runs is not read as certainty. Otherwise the
 * spread is the runs' own, and at least that of one more in the runs.
 */
export function meanUpper(
  cheap: readonly number[],
  costly: readonly number[],
  rare = false,
): number {
  const spread = (values: readonly number[]) =>
    Math.max(variance(values), (rare ? mean(values) : 0) + 1 / values.length) / values.length;
  return mean(cheap) - mean(costly) + Z * Math.sqrt(spread(cheap) + spread(costly));
}

interface RouteRun {
  run: RunSummary;
  sessionId: string;
  model: string;
  /** The run's model spend; null when one of its model calls has no price. */
  costUsd: number | null;
  tokens: number;
  noAnswer: boolean;
  toolErrors: number;
  steps: number;
  firstInput: number;
  segment: string | null;
  eventId: string;
  calls: readonly ToolCall[];
}

/** The model nearly all of a run's model tokens are on; null for a run that mixes models, or that names none. */
export function runModel(models: readonly ModelCall[]): string | null {
  const byModel = new Map<string, number>();
  let total = 0;
  for (const call of models) {
    total += call.tokens;
    if (call.model) byModel.set(call.model, (byModel.get(call.model) ?? 0) + call.tokens);
  }
  const [top] = [...byModel].sort((a, b) => b[1] - a[1]);
  return top && total > 0 && top[1] >= SINGLE_MODEL_SHARE * total ? top[0] : null;
}

/** The share of runs that are on one model; null without a run to read. What a fix that moves a task off the model should lower. */
export function modelRunShare(
  timelines: readonly SessionTimeline[],
  model: string,
): { value: number; base: number } | null {
  const runs = [...callsByRun(timelines).values()].filter((entry) => entry.models.length > 0);
  if (runs.length === 0) return null;
  const on = runs.filter((entry) => runModel(entry.models) === model).length;
  return { value: on / runs.length, base: runs.length };
}

/** The tools half or more of a task's runs call, most used first, three at most: what the task is told by where it has no name. */
function taskTools(runs: readonly RouteRun[]): string | null {
  const counts = new Map<string, number>();
  for (const run of runs)
    for (const toolId of new Set(run.calls.map((call) => call.toolId)))
      counts.set(toolId, (counts.get(toolId) ?? 0) + 1);
  const common = [...counts]
    .filter(([, n]) => n >= 0.5 * runs.length)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([toolId]) => toolId);
  return common.length > 0 ? common.join(", ") : null;
}

interface Side {
  model: string;
  runs: RouteRun[];
  priced: number[];
}

/** What a million tokens cost on a side: its runs' spend over their tokens. */
function perMillionTokens(side: Side): number {
  const tokens = side.runs.reduce((total, run) => total + run.tokens, 0);
  const usd = side.priced.reduce((total, n) => total + n, 0);
  return tokens > 0 ? (1_000_000 * usd) / tokens : 0;
}

const tally = (runs: readonly RouteRun[], hit: (run: RouteRun) => boolean) => ({
  hit: runs.filter(hit).length,
  runs: runs.length,
});
const topSegment = (runs: readonly RouteRun[]): string | null => {
  const counts = new Map<string, number>();
  let named = 0;
  for (const run of runs) {
    if (!run.segment) continue;
    named += 1;
    counts.set(run.segment, (counts.get(run.segment) ?? 0) + 1);
  }
  const [top] = [...counts].sort((a, b) => b[1] - a[1]);
  return top && top[1] >= 0.5 * named ? top[0] : null;
};

/** What the two sides show: null when the cheaper side is not shown to be the same work, cheaper, and no worse. */
function compare(costly: Side, cheap: Side): Record<string, ProblemMetric> | null {
  const cost = mean(costly.priced);
  const cheapCost = mean(cheap.priced);
  // Cheaper by a fifth or more, and by more than the spread of the runs' cost.
  if (!(cost > 0) || cheapCost > (1 - ROUTE_MIN_SAVING_SHARE) * cost) return null;
  const costSpread = Math.sqrt(
    variance(costly.priced) / costly.priced.length + variance(cheap.priced) / cheap.priced.length,
  );
  if (cost - cheapCost - Z * costSpread <= 0) return null;
  // The saving is the model's only where a token costs less too: smaller runs are not a cheaper model.
  const price = perMillionTokens(costly);
  const cheapPrice = perMillionTokens(cheap);
  if (!(price > 0) || cheapPrice > (1 - ROUTE_MIN_SAVING_SHARE) * price) return null;
  const saving = Math.min(1 - cheapCost / cost, 1 - cheapPrice / price);
  // The same work, as far as the traces show: what a run starts from, and where it runs.
  const input = median(costly.runs.map((run) => run.firstInput));
  const cheapInput = median(cheap.runs.map((run) => run.firstInput));
  if (!(input > 0) || !(cheapInput > 0)) return null;
  if (Math.max(input, cheapInput) / Math.min(input, cheapInput) > ROUTE_INPUT_FACTOR) return null;
  const segment = topSegment(costly.runs);
  const cheapSegment = topSegment(cheap.runs);
  if (segment && cheapSegment && segment !== cheapSegment) return null;
  // No worse on what the traces show of a run's result.
  const failed = tally(costly.runs, (run) => run.run.failed);
  const cheapFailed = tally(cheap.runs, (run) => run.run.failed);
  const noAnswer = tally(costly.runs, (run) => run.noAnswer);
  const cheapNoAnswer = tally(cheap.runs, (run) => run.noAnswer);
  const errors = costly.runs.map((run) => run.toolErrors);
  const cheapErrors = cheap.runs.map((run) => run.toolErrors);
  const steps = costly.runs.map((run) => run.steps);
  const cheapSteps = cheap.runs.map((run) => run.steps);
  const failedUpper = rateUpper(cheapFailed, failed);
  const noAnswerUpper = rateUpper(cheapNoAnswer, noAnswer);
  const errorsUpper = meanUpper(cheapErrors, errors, true);
  const stepsUpper = meanUpper(cheapSteps, steps);
  if (
    failedUpper > ROUTE_RATE_MARGIN ||
    noAnswerUpper > ROUTE_RATE_MARGIN ||
    errorsUpper > ROUTE_ERRORS_MARGIN ||
    stepsUpper > stepsMargin(mean(steps))
  )
    return null;
  return {
    model: costly.model,
    cheaperModel: cheap.model,
    modelRuns: costly.runs.length,
    cheaperRuns: cheap.runs.length,
    costPerRun: roundUsd(cost),
    cheaperCostPerRun: roundUsd(cheapCost),
    pricePerMTok: round(price),
    cheaperPricePerMTok: round(cheapPrice),
    // The smaller of the two savings, a run and a token: what the model itself saves.
    savingShare: round(saving),
    // What the window's runs on the costlier model would have cost less on the cheaper one.
    savingUsd: roundUsd(saving * cost * costly.runs.length),
    failedRuns: failed.hit,
    cheaperFailedRuns: cheapFailed.hit,
    noAnswerRuns: noAnswer.hit,
    cheaperNoAnswerRuns: cheapNoAnswer.hit,
    toolErrorsPerRun: round(mean(errors), 2),
    cheaperToolErrorsPerRun: round(mean(cheapErrors), 2),
    stepsPerRun: round(mean(steps), 2),
    cheaperStepsPerRun: round(mean(cheapSteps), 2),
    firstInputTokens: Math.round(input),
    cheaperFirstInputTokens: Math.round(cheapInput),
    // The upper end of each difference's range, as the margins read it.
    failedUpper: round(failedUpper),
    noAnswerUpper: round(noAnswerUpper),
    toolErrorsUpper: round(errorsUpper),
    stepsUpper: round(stepsUpper),
    ...(segment ? { segment } : {}),
  };
}

/** The runs of a task on a costlier model, where a cheaper model is shown to do the same task no worse. */
export function detectModelRoute(
  runs: readonly RunSummary[],
  timelines: readonly SessionTimeline[],
): WindowFindings {
  const none: WindowFindings = { instances: [], facts: new Map() };
  const byRun = callsByRun(timelines);
  const withModels = runs.flatMap((run) => {
    const entry = byRun.get(run.traceId);
    return entry && entry.models.length > 0 ? [{ run, entry }] : [];
  });
  // A run that calls a tool has a model call that asks for the call and one that reads its result. Where
  // the runs send one model span a run, the steps of a run and what it starts from cannot be read.
  const withCalls = withModels.filter(({ entry }) => entry.calls.length > 0);
  const stepped = withCalls.filter(({ entry }) => entry.models.length >= 2).length;
  if (stepped < ROUTE_STEPPED_SHARE * withCalls.length) return none;
  // How a run ended is one of the four outcomes: where the traces do not say it, nothing can be shown to be no worse.
  const cutOff = cutOffReader(withModels.map(({ entry }) => entry.models));
  if (!cutOff) return none;
  const byTask = new Map<string, RouteRun[]>();
  const mixed = new Map<string, number>();
  for (const { run, entry } of withModels) {
    if (!run.task) continue;
    const model = runModel(entry.models);
    if (!model) {
      mixed.set(run.task, (mixed.get(run.task) ?? 0) + 1);
      continue;
    }
    const models = [...entry.models].sort((a, b) => a.at - b.at);
    const priced = models.every((call) => call.costUsd !== null);
    const list = byTask.get(run.task) ?? [];
    byTask.set(run.task, list);
    list.push({
      run,
      sessionId: entry.sessionId,
      model,
      costUsd: priced ? models.reduce((total, call) => total + (call.costUsd ?? 0), 0) : null,
      tokens: models.reduce((total, call) => total + call.tokens, 0),
      noAnswer: !run.failed && cutOff(entry.models),
      toolErrors: entry.calls.filter((call) => call.outcome === "error").length,
      steps: models.length,
      firstInput: models[0]!.inputTokens,
      segment: entry.calls.find((call) => call.segment)?.segment ?? null,
      eventId: models[0]!.eventId ?? entry.calls[0]?.eventId ?? run.traceId,
      calls: entry.calls,
    });
  }

  const instances: ProblemInstance[] = [];
  const facts = new Map<string, Record<string, ProblemMetric>>();
  for (const [task, taskRuns] of byTask) {
    const ordered = [...taskRuns].sort((a, b) => a.run.at - b.run.at);
    const middle = ordered[Math.floor(ordered.length / 2)]!.run.at;
    const byModel = new Map<string, RouteRun[]>();
    for (const run of taskRuns) {
      const list = byModel.get(run.model) ?? [];
      byModel.set(run.model, list);
      list.push(run);
    }
    // Enough runs of the task on the model, priced, in both halves of the window.
    const sides: Side[] = [...byModel].flatMap(([model, list]) => {
      const priced = list.flatMap((run) => (run.costUsd === null ? [] : [run.costUsd]));
      const early = list.filter((run) => run.run.at < middle).length;
      return priced.length === list.length &&
        list.length >= ROUTE_MIN_RUNS &&
        early >= ROUTE_HALF_MIN_RUNS &&
        list.length - early >= ROUTE_HALF_MIN_RUNS
        ? [{ model, runs: list, priced }]
        : [];
    });
    if (sides.length < 2) continue;
    const cheapestFirst = [...sides].sort((a, b) => mean(a.priced) - mean(b.priced));
    for (const costly of sides) {
      // The cheapest model that is shown to do the task no worse.
      let found: Record<string, ProblemMetric> | null = null;
      for (const cheap of cheapestFirst) {
        if (cheap === costly) continue;
        found = compare(costly, cheap);
        if (found) break;
      }
      if (!found) continue;
      const subjectKey = `${task}|${costly.model}`;
      for (const one of costly.runs) {
        instances.push({
          kind: "costlier_model",
          subjectKey,
          toolIds: [],
          sessionId: one.sessionId,
          startAt: one.run.at,
          endAt: one.run.at + one.run.durationMs,
          calls: one.calls.length,
          toolMs: one.calls.reduce((total, call) => total + (call.tookMs ?? 0), 0),
          argsBytes: one.calls.reduce((total, call) => total + (call.argsBytes ?? 0), 0),
          eventId: one.eventId,
          eventIds: [one.eventId],
          costUsd: one.costUsd,
          tokens: one.tokens,
          metrics: {},
        });
      }
      const share = modelRunShare(timelines, costly.model);
      const tools = taskTools(taskRuns);
      facts.set(`costlier_model:${subjectKey}`, {
        task,
        ...(tools ? { taskTools: tools } : {}),
        taskRuns: taskRuns.length,
        mixedRuns: mixed.get(task) ?? 0,
        ...found,
        // The share of all runs on the costlier model, and what it is without these runs.
        ...(share
          ? {
              modelShare: round(share.value),
              modelShareWithout: round(
                Math.max(0, share.value * share.base - costly.runs.length) / share.base,
              ),
            }
          : {}),
      });
    }
  }
  return { instances, facts };
}
