import assert from "node:assert/strict";
import { test } from "node:test";
import type { EvalBadge } from "@/lib/views/eval-gate/types";
import type { CaseOutcome } from "@/lib/views/fix-tests/domain/result";
import {
  dailySeries,
  type FixCardInput,
  fixCardVisual,
  LIVE_DAYS,
  liveShown,
  MAX_CELLS,
} from "./card-visual";

const NOW = new Date("2026-12-16T15:00:00Z");

const outcome = (
  caseId: string,
  change: CaseOutcome["change"],
  before: CaseOutcome["before"],
  after: CaseOutcome["after"],
): CaseOutcome => ({ caseId, name: `case ${caseId}`, change, before, after });

const CASES: CaseOutcome[] = [
  outcome("1", "unchanged", "pass", "pass"),
  outcome("2", "fixed", "fail", "pass"),
  outcome("3", "unchanged", "fail", "fail"),
  outcome("4", "fixed", "fail", "pass"),
  outcome("5", "unchanged", "pass", "pass"),
  outcome("6", "inconclusive", "invalid", "invalid"),
];

const BASE: FixCardInput = {
  fix: {
    id: "prompt:p1",
    kindLabel: "Prompt edit",
    subject: { tasks: [{ label: "Refund questions" }] },
    issues: [],
  },
  stage: {
    stage: "ready",
    attention: [],
    test: {
      state: "done",
      passed: true,
      method: { evalName: "Refunds" },
      changed: {
        fixed: [
          { caseId: "2", name: "case 2" },
          { caseId: "4", name: "case 4" },
        ],
        regressed: [],
      },
      cases: CASES,
    },
  },
  badge: null,
  failures: [],
  now: NOW,
};

const withStage = (over: Partial<NonNullable<FixCardInput["stage"]>>): FixCardInput => ({
  ...BASE,
  stage: { ...(BASE.stage as NonNullable<FixCardInput["stage"]>), ...over },
});

test("a ready fix with a passed test says Ready to apply, with the header facts", () => {
  const visual = fixCardVisual(BASE);
  assert.equal(visual.fixId, "prompt:p1");
  assert.equal(visual.kindLabel, "Prompt edit");
  assert.equal(visual.task, "Refund questions");
  assert.deepEqual(visual.stage, { code: "ready", label: "Ready to apply", tone: "ready" });
  assert.deepEqual(visual.attention, []);
});

test("the eval counts passes before and after, fixed and regressed, from the test's cases", () => {
  const evalResult = fixCardVisual(BASE).eval;
  assert.ok(evalResult);
  assert.equal(evalResult.caption, "Eval · Refunds");
  assert.equal(evalResult.before, 2);
  assert.equal(evalResult.after, 4);
  assert.equal(evalResult.total, 6);
  assert.equal(evalResult.fixed, 2);
  assert.equal(evalResult.regressed, 0);
});

test("the tick cells put regressed and fixed cases first, then passes, fails and invalid ones", () => {
  const input = withStage({
    test: {
      ...(BASE.stage?.test as NonNullable<NonNullable<FixCardInput["stage"]>["test"]>),
      cases: [...CASES, outcome("7", "regressed", "pass", "fail")],
    },
  });
  const cells = fixCardVisual(input).eval?.cells.map((cell) => cell.state);
  assert.deepEqual(cells, ["regressed", "fixed", "fixed", "pass", "pass", "fail", "invalid"]);
});

test("the tick cells stop at the cap and count the rest", () => {
  const many = Array.from({ length: MAX_CELLS + 5 }, (_, i) =>
    outcome(String(i), "unchanged", "pass", "pass"),
  );
  const input = withStage({
    test: {
      ...(BASE.stage?.test as NonNullable<NonNullable<FixCardInput["stage"]>["test"]>),
      cases: many,
    },
  });
  const evalResult = fixCardVisual(input).eval;
  assert.equal(evalResult?.cells.length, MAX_CELLS);
  assert.equal(evalResult?.more, 5);
  assert.equal(evalResult?.total, MAX_CELLS + 5);
});

test("a blocked fix says what needs attention and never Ready to apply", () => {
  const visual = fixCardVisual(
    withStage({
      stage: "blocked",
      attention: [{ text: "Only 3 of 5 required cases were compared on both runs." }],
    }),
  );
  assert.deepEqual(visual.stage, { code: "blocked", label: "Needs attention", tone: "attention" });
  assert.deepEqual(visual.attention, ["Only 3 of 5 required cases were compared on both runs."]);
});

test("a handed-off fix says Handed off, never Applying or Ready to apply", () => {
  const visual = fixCardVisual(withStage({ stage: "handed_off", attention: [], test: null }));
  assert.deepEqual(visual.stage, { code: "handed_off", label: "Handed off", tone: "quiet" });
  const applying = fixCardVisual(withStage({ stage: "applying", attention: [], test: null }));
  assert.equal(applying.stage.label, "Applying");
});

test("property: Ready to apply only when the stage is ready and no test failed its gates", () => {
  const stages = [
    "drafted",
    "testing",
    "revising",
    "blocked",
    "ready",
    "applying",
    "handed_off",
    "shipped",
  ];
  for (const stage of stages) {
    for (const passed of [true, false]) {
      for (const hasTest of [true, false]) {
        const base = BASE.stage?.test as NonNullable<NonNullable<FixCardInput["stage"]>["test"]>;
        const visual = fixCardVisual(
          withStage({ stage, test: hasTest ? { ...base, passed } : null }),
        );
        const ready = visual.stage.label === "Ready to apply";
        assert.equal(ready, stage === "ready" && (!hasTest || passed), `${stage} ${passed}`);
      }
    }
  }
});

test("a fix with a simulation and no test shows the simulation's pass counts, with no cells", () => {
  const badge: EvalBadge = {
    state: "done",
    verdict: "better",
    before: { passed: 9, total: 24, passRate: 0.375, score: null },
    after: { passed: 17, total: 24, passRate: 0.7, score: null },
    runs: 24,
    finishedAt: null,
    stale: false,
  };
  const visual = fixCardVisual({ ...withStage({ test: null }), badge });
  assert.deepEqual(visual.eval, {
    caption: "Simulation · 24 past runs",
    before: 9,
    after: 17,
    total: 24,
    fixed: null,
    regressed: null,
    cells: [],
    more: 0,
  });
});

test("no done test and no done simulation: no eval block", () => {
  const running = withStage({
    test: {
      ...(BASE.stage?.test as NonNullable<NonNullable<FixCardInput["stage"]>["test"]>),
      state: "running",
      cases: [],
    },
  });
  assert.equal(fixCardVisual({ ...running, badge: { state: "pending", runs: 4 } }).eval, null);
});

test("the live trend counts the fix's failures per day over the last 7 days", () => {
  const failures = [
    new Date("2026-12-16T01:00:00Z"),
    new Date("2026-12-16T09:00:00Z"),
    new Date("2026-12-14T12:00:00Z"),
    new Date("2026-12-10T00:00:00Z"),
    // Outside the window: not counted.
    new Date("2026-12-09T23:59:59Z"),
  ];
  const live = fixCardVisual({ ...BASE, failures }).live;
  assert.ok(live);
  assert.equal(live.caption, "Live runs · 7 days");
  assert.equal(live.display, "4");
  assert.deepEqual(
    live.points?.map((point) => [point.day, point.value]),
    [
      ["2026-12-10", 1],
      ["2026-12-11", 0],
      ["2026-12-12", 0],
      ["2026-12-13", 0],
      ["2026-12-14", 1],
      ["2026-12-15", 0],
      ["2026-12-16", 2],
    ],
  );
});

test("a fix with no live series shows its issue's figure without a trend, else nothing", () => {
  const issue = {
    title: "Wrong tool keeps showing up",
    figure: { display: "41%", caption: "of lists" },
  };
  const withIssue = fixCardVisual({
    ...BASE,
    failures: null,
    fix: { ...BASE.fix, issues: [issue] },
  });
  assert.deepEqual(withIssue.live, {
    label: "Wrong tool keeps showing up",
    caption: "Live runs",
    display: "41% of lists",
    points: null,
  });
  assert.equal(fixCardVisual({ ...BASE, failures: null }).live, null);
});

test("a fix with no stage read reads as drafting, with no eval", () => {
  const visual = fixCardVisual({ ...BASE, stage: null });
  assert.equal(visual.stage.code, "drafted");
  assert.equal(visual.eval, null);
});

test("property: a daily series has one point per day, oldest first, and sums the window", () => {
  for (let seed = 0; seed < 50; seed++) {
    const times = Array.from(
      { length: seed % 13 },
      (_, i) => new Date(NOW.getTime() - ((i * 7919 * (seed + 1)) % (10 * 86_400_000))),
    );
    const series = dailySeries(times, NOW, LIVE_DAYS);
    assert.equal(series.length, LIVE_DAYS);
    const days = series.map((point) => point.day);
    assert.deepEqual(days, [...days].sort());
    const start = Date.parse(`${days[0]}T00:00:00Z`);
    const inside = times.filter((time) => time.getTime() >= start && time <= NOW).length;
    assert.equal(
      series.reduce((sum, point) => sum + point.value, 0),
      inside,
    );
  }
});

test("a live count of zero is no figure to show, and a figure with no series is", () => {
  const live = { label: "Failed runs like these", caption: "Live runs", display: "0" };
  const points = (value: number) => [{ day: "2026-12-29", value }];
  assert.equal(liveShown({ live: { ...live, points: points(0) } }), null);
  assert.equal(liveShown({ live: { ...live, points: points(2) } })?.label, live.label);
  assert.equal(liveShown({ live: { ...live, points: null } })?.label, live.label);
  assert.equal(liveShown({ live: null }), null);
});

test("a fix that no eval has tested says so, and any other attention does not", () => {
  const untested = (code: string) =>
    fixCardVisual(withStage({ stage: "drafted", test: null, attention: [{ code, text: "why" }] }))
      .untested;
  assert.equal(untested("not_tested"), true);
  assert.equal(untested("test_no_eval"), true);
  assert.equal(untested("prompt_base_moved"), undefined);
});
