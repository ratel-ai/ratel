import assert from "node:assert/strict";
import { test } from "node:test";
import type { CaseChange, ComparedCase } from "../domain/compare";
import type { Variant } from "../domain/experiment";
import {
  compareFigures,
  costText,
  type FiguredRun,
  type FigureTrial,
  figureDifferences,
  figuresByVariant,
  figureTexts,
  runFigures,
  timeText,
} from "../domain/run-figures";
import { snapshotOf } from "../domain/score";
import { scoreRun } from "../experiments";
import { NO_REFUND } from "./support";

const trial = (costUsd: number | null, durationMs: number | null, caseId = "a"): FigureTrial => ({
  caseVersionId: `${caseId}-v1`,
  costUsd,
  durationMs,
  result: "pass",
  reason: null,
});

/** A case with the same version id in both runs, unless one side has none. */
function compared(caseId: string, change: CaseChange): ComparedCase {
  const side = {
    versionId: `${caseId}-v1`,
    number: 1,
    status: "pass" as const,
    counts: { pass: 1, fail: 0, invalid: 0, open: 0 },
  };
  return {
    caseId,
    name: caseId,
    change,
    baseline: change === "added" ? null : side,
    candidate: change === "removed" ? null : side,
  };
}

const figures = (
  before: FigureTrial[],
  after: FigureTrial[],
  cases = [compared("a", "unchanged")],
) => compareFigures(before, after, cases);

test("the cost is the mean of the trials that report one, and the others are counted apart", () => {
  assert.deepEqual(runFigures([trial(0.01, 100), trial(0.03, 300), trial(null, 200)]), {
    trials: 3,
    noCost: 1,
    noTime: 0,
    totalCostUsd: 0.04,
    meanCostUsd: 0.02,
    medianMs: 200,
    slowestMs: 300,
  });
});

test("a reported cost of 0 is a cost, and no trial gives no figure", () => {
  assert.equal(runFigures([trial(0, 1), trial(0.02, 1)]).meanCostUsd, 0.01);
  assert.deepEqual(runFigures([]), {
    trials: 0,
    noCost: 0,
    noTime: 0,
    totalCostUsd: null,
    meanCostUsd: null,
    medianMs: null,
    slowestMs: null,
  });
});

test("the time is the median, with no trial that did not run", () => {
  const times = (...all: Array<number | null>) =>
    runFigures(all.map((ms) => trial(1, ms))).medianMs;
  assert.equal(times(100, 9_000, 200), 200);
  assert.equal(times(100, 200, 300, 9_000), 250);
  assert.equal(times(null, 100, null), 100);
  assert.equal(times(null), null);
  // An agent that did not start is stored with a time of 0 (`sandboxes/container-run`).
  assert.equal(times(0, 100, 0), 100);
  assert.equal(times(0), null);
});

test("the difference reads only the cases that the verdict compares", () => {
  const cases = [
    compared("a", "regressed"),
    compared("new", "added"),
    compared("old", "removed"),
    compared("other scorers", "excluded"),
  ];
  const noise = ["new", "old", "other scorers"].map((id) => trial(9, 90_000, id));
  const found = figures([trial(0.02, 4_000), ...noise], [trial(0.03, 3_000), ...noise], cases);
  assert.equal(found.baseline.trials, 1);
  assert.equal(found.baseline.meanCostUsd, 0.02);
  assert.equal(found.candidate.meanCostUsd, 0.03);
  assert.ok(Math.abs((found.costChange ?? 0) - 0.5) < 1e-9);
  assert.equal(found.timeChange, -0.25);
});

test("the cost and the time as text, with the difference", () => {
  const both = figures([trial(0.032, 4_200)], [trial(0.045, 3_900)]);
  assert.equal(costText(both), "$0.032 → $0.045 (+41%)");
  assert.equal(timeText(both), "4.2 s → 3.9 s (−7%)");
  const same = figures([trial(0.0002, 800)], [trial(0.0002, 801)]);
  assert.equal(costText(same), "$0.00020 → $0.00020 (0%)");
  assert.equal(timeText(same), "800 ms → 801 ms (0%)");
});

test("a small cost keeps two significant digits, and is never $0.00", () => {
  const shown = (usd: number) => costText(figures([trial(usd, 1)], [trial(usd, 1)])).split(" ")[0];
  assert.deepEqual([0, 0.00000012, 0.000234, 0.0999, 0.996, 1.234, 12, 1234.5].map(shown), [
    "$0",
    "$0.00000012",
    "$0.00023",
    "$0.10",
    "$1.00",
    "$1.23",
    "$12.00",
    "$1,234.50",
  ]);
});

test("a time rounds before it takes its unit", () => {
  const shown = (ms: number) => timeText(figures([trial(1, ms)], [trial(1, ms)])).split(" → ")[0];
  assert.deepEqual([0.6, 999.4, 999.6, 59_940, 59_960, 72_000, 119_900].map(shown), [
    "1 ms",
    "999 ms",
    "1.0 s",
    "59.9 s",
    "1 min 0 s",
    "1 min 12 s",
    "2 min 0 s",
  ]);
});

test("with a trial that reports no cost, the text says how many and gives no difference", () => {
  const after = figures([trial(0.02, 1), trial(0.02, 1)], [trial(0.04, 1), trial(null, 1)]);
  assert.equal(after.costChange, null);
  assert.equal(costText(after), "$0.020 → $0.040 (no cost: 1 of 2 trials after)");
  const each = figures([trial(null, 1), trial(0.02, 1)], [trial(null, 1)]);
  assert.equal(
    costText(each),
    "$0.020 → none (no cost: 1 of 2 trials before, 1 of 1 trials after)",
  );
});

test("with no cost at all, the text says so", () => {
  const none = figures([trial(null, 1_000)], [trial(null, 2_000)]);
  assert.equal(costText(none), "no cost reported");
  assert.equal(timeText(none), "1.0 s → 2.0 s (+100%)");
});

test("runs with no trial that ran, or with no case in both, show no figure", () => {
  const invalid = figures([trial(null, null)], [trial(null, null)]);
  assert.equal(costText(invalid), "—");
  assert.equal(timeText(invalid), "—");
  assert.equal(costText(figures([trial(1, 1)], [trial(1, 1)], [compared("a", "added")])), "—");
  assert.equal(
    timeText(figures([trial(1, 1_000)], [trial(1, null)])),
    "1.0 s → — (no time: 1 of 1 trials after)",
  );
});

test("a cost that was 0 gives no difference in percent", () => {
  assert.equal(costText(figures([trial(0, 1)], [trial(0.02, 1)])), "$0 → $0.020");
});

test("with a trial that has no time, the text says how many and gives no difference", () => {
  // The slow runs that timed out have no time: without them, the agent looks as fast as before.
  const slower = figures(
    [trial(1, 4_200), trial(1, 4_200)],
    [trial(1, 4_200), trial(null, null), trial(null, 0)],
  );
  assert.equal(slower.timeChange, null);
  assert.equal(timeText(slower), "4.2 s → 4.2 s (no time: 2 of 3 trials after)");
});

test("an agent that ends with an error is not a fast one, and a failed score keeps its time", async () => {
  const run = (over: object) =>
    scoreRun(
      {
        scorerSnapshots: { "a-v1": [snapshotOf(NO_REFUND)] },
        target: { kind: "sandbox" },
      } as never,
      { caseVersionId: "a-v1" } as never,
      {} as never,
      { traceId: null, reason: null, ...over } as never,
      {} as never,
    );
  // The start of a container in command mode takes some time, also when it fails.
  const broke = await run({
    status: "failed",
    result: {
      toolCalls: [],
      usage: { durationMs: 151 },
      error: { type: "exit", message: "exit code 125" },
    },
  });
  const failedScore = await run({
    status: "completed",
    result: {
      output: {},
      toolCalls: [{ name: "refund_order", arguments: {}, source: "fake" }],
      usage: { durationMs: 3_000 },
    },
  });
  assert.deepEqual([broke.result, failedScore.result], ["fail", "fail"]);
  const of = (outcome: Pick<FigureTrial, "costUsd" | "durationMs" | "result" | "reason">) =>
    runFigures([{ caseVersionId: "a-v1", ...outcome }]);
  assert.deepEqual([of(broke).medianMs, of(broke).noTime], [null, 1]);
  assert.deepEqual([of(failedScore).medianMs, of(failedScore).noTime], [3_000, 0]);
});

const ofVariant = (variant: number, costUsd: number | null, durationMs: number) => ({
  ...trial(costUsd, durationMs),
  variant,
});
const BIG = { index: 0, params: { model: "big", tone: "short" } };
const SMALL = { index: 1, params: { model: "small", tone: "short" } };
const figured = (
  variants: Variant[],
  trials: FiguredRun["trials"],
  evalId: string | null = "e",
  params: Record<string, unknown> = {},
) => ({ experiment: { evalId, variants, params }, trials }) satisfies FiguredRun;
const COMPARED = { ok: true as const, cases: [compared("a", "unchanged")] };

test("the figures have no float noise", () => {
  const { totalCostUsd, meanCostUsd } = runFigures([0.1, 0.2, 0.3].map((usd) => trial(usd, 1)));
  assert.deepEqual([totalCostUsd, meanCostUsd], [0.6, 0.2]);
});

test("a trial that did not end is in no figure", () => {
  const open = { ...trial(null, null), result: null };
  assert.deepEqual(runFigures([open, trial(0.02, 100)]), runFigures([trial(0.02, 100)]));
});

test("a matrix has the figures of each variant, and the run has no mean over its models", () => {
  const trials = [ofVariant(0, 0.25, 9_000), ofVariant(0, 0.5, 7_000), ofVariant(1, 0.125, 1_000)];
  const { run, variants } = figuresByVariant(figured([BIG, SMALL], trials));
  assert.deepEqual([run.meanCostUsd, run.medianMs], [null, null]);
  assert.deepEqual([run.totalCostUsd, run.slowestMs, run.trials], [0.875, 9_000, 3]);
  assert.deepEqual(
    variants.map(({ index, figures: one }) => [index, one.meanCostUsd, one.medianMs]),
    [
      [0, 0.375, 8_000],
      [1, 0.125, 1_000],
    ],
  );
  const one = figuresByVariant(figured([BIG], [ofVariant(0, 0.3, 9_000)]));
  assert.equal(one.run.meanCostUsd, 0.3);
});

test("the difference of a matrix is the one of each variant, with the same params", () => {
  // The other order of the variants and of the params.
  const before = figured(
    [
      { index: 0, params: { tone: "short", model: "small" } },
      { index: 1, params: { tone: "short", model: "big" } },
    ],
    [ofVariant(0, 0.01, 1_000), ofVariant(1, 0.2, 8_000)],
  );
  const after = figured(
    [BIG, SMALL, { index: 2, params: { model: "new", tone: "short" } }],
    [ofVariant(0, 0.4, 8_000), ofVariant(1, 0.01, 500), ofVariant(2, 1, 1)],
  );
  const found = figureDifferences(before, after, COMPARED);
  assert.equal(found.run.missing?.reason, "variants");
  assert.deepEqual(
    found.variants.map(({ comparison: one }) => one && [one.costChange, one.timeChange]),
    [[1, 0], [0, -0.5], null],
  );
  assert.deepEqual(
    found.variants.map(({ missing }) => missing?.reason ?? null),
    [null, null, "no_such_variant"],
  );
});

test("each variant reads a baseline with no matrix, and a run with no matrix reads no matrix", () => {
  const single = figured([], [ofVariant(0, 0.2, 4_000)]);
  const matrix = figured([BIG, SMALL], [ofVariant(0, 0.4, 8_000), ofVariant(1, 0.1, 2_000)]);
  const changes = figureDifferences(single, matrix, COMPARED).variants;
  assert.deepEqual(
    changes.map(({ comparison: one }) => one?.costChange),
    [1, -0.5],
  );
  const back = figureDifferences(matrix, single, COMPARED);
  assert.deepEqual(back.variants, []);
  assert.equal(back.run.comparison, null);
  assert.equal(back.run.missing?.reason, "baseline_variants");
  assert.equal(figureDifferences(single, single, COMPARED).run.comparison?.costChange, 0);
});

test("a change names the params of both runs, also with no matrix", () => {
  const trials = [ofVariant(0, 0.2, 4_000)];
  const small = figured([], trials, "e", { model: "small", tone: "short" });
  const large = figured([], trials, "e", { model: "large", tone: "short" });
  const { run } = figureDifferences(small, large, COMPARED);
  assert.deepEqual(run.baselineParams, { model: "small", tone: "short" });
  assert.deepEqual(run.params, { model: "large", tone: "short" });
  const matrix = figured([{ index: 0, params: { model: "big" } }], trials, "e", { tone: "short" });
  const [variant] = figureDifferences(small, matrix, COMPARED).variants;
  assert.deepEqual(variant.params, { model: "big", tone: "short" });
  assert.deepEqual(variant.baselineParams, { model: "small", tone: "short" });
});

test("each missing comparison says why", () => {
  const trials = [ofVariant(0, 0.2, 4_000)];
  const single = figured([], trials);
  const why = (before: FiguredRun, after: FiguredRun) => {
    const { run, variants } = figureDifferences(before, after, COMPARED);
    assert.deepEqual([run.comparison, variants], [null, []]);
    return run.missing?.reason;
  };
  assert.equal(why(figured([], trials, null), figured([], trials, null)), "suite_run");
  assert.equal(why(figured([], trials, "other"), single), "other_eval");
  const refusal = { ok: false, reason: "not_completed", message: "It runs.", scorers: [] } as const;
  assert.deepEqual(figureDifferences(single, single, { ...refusal, scorers: [] }).run.missing, {
    reason: "not_completed",
    message: "It runs.",
  });
});

test("a matrix whose trials all have a cost never says that no cost is reported", () => {
  const { run } = figuresByVariant(
    figured([BIG, SMALL], [ofVariant(0, 0.02, 1), ofVariant(1, 0.02, 1)]),
  );
  const { meanCost, totalCost } = figureTexts(run);
  assert.deepEqual([meanCost.value, totalCost.value], ["—", "$0.040"]);
});

test("the figures of one run as text use the words of the comparison", () => {
  const some = runFigures([trial(0.02, 1_000), trial(0.04, 3_000), trial(null, null)]);
  const noCost = "no cost: 1 of 3 trials";
  const noTime = "no time: 1 of 3 trials";
  assert.deepEqual(figureTexts(some), {
    meanCost: { value: "$0.030", note: noCost },
    totalCost: { value: "$0.060", note: noCost },
    medianTime: { value: "2.0 s", note: noTime },
    slowestTime: { value: "3.0 s", note: noTime },
  });
  const text = (all: FigureTrial[]) => {
    const { meanCost, medianTime } = figureTexts(runFigures(all));
    return [meanCost.value, medianTime.value];
  };
  assert.deepEqual(text([trial(null, 1_000)]), ["no cost reported", "1.0 s"]);
  assert.deepEqual(text([trial(null, null)]), ["—", "—"]);
  assert.equal(figureTexts(runFigures([trial(0.02, 1)])).meanCost.note, null);
});
