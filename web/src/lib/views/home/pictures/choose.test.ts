import assert from "node:assert/strict";
import { test } from "node:test";
import type { CardEvidenceData } from "../card-evidence";
import type { NeedsYouCard } from "../needs-you";
import { cardPicture } from "./choose";
import { moonOfCase, ringOf } from "./fix-ring";

type Input = Parameters<typeof cardPicture>[0];
const card = (over: Partial<NeedsYouCard> = {}): Input => ({
  kind: "notification",
  status: "open",
  why: null,
  evidence: [],
  action: null,
  visual: null,
  ...over,
});
const alert = (operator: string, measure = "latency", threshold = 9) =>
  card({
    kind: "proposal",
    action: {
      operationId: "change_alert",
      params: {
        alert: {
          name: "Slow",
          operator,
          threshold,
          query: { kind: "metric", measures: [{ measure }] },
        },
      },
    },
  });
const fixCard = (fix: object) =>
  card({ visual: [{ type: "fix", fixId: "f" }], fix: { live: null, eval: null, ...fix } as never });
const step = (over: object) => ({
  id: "s",
  name: "lookup",
  kind: "tool" as const,
  failed: false,
  depth: 1,
  durationMs: 10,
  offsetRatio: 0,
  durationRatio: 0.1,
  ...over,
});

test("a fix with a test is a ring: what the fix helps, what passes, what fails", () => {
  const picture = cardPicture(
    fixCard({
      eval: { before: 3, after: 5, total: 7, fixed: 3, regressed: 1, cells: [], more: 0 },
    }),
    null,
  );
  assert.deepEqual(picture, {
    kind: "ring",
    passed: 5,
    fixed: 3,
    cases: ["fixed", "fixed", "fixed", "pass", "pass", "fail", "fail"],
  });
});

test("a simulation does not say which case the fix helps, so no case is marked", () => {
  const picture = cardPicture(
    fixCard({
      eval: { before: 1, after: 2, total: 2, fixed: null, regressed: null, cells: [], more: 0 },
    }),
    null,
  );
  assert.deepEqual(picture, {
    kind: "ring",
    passed: 2,
    fixed: 0,
    cases: ["pass", "pass"],
  });
});

test("a fix with only its live runs draws their days", () => {
  const points = [2, 0, 4].map((value, day) => ({ day: `2026-12-0${day + 1}`, value }));
  assert.deepEqual(cardPicture(fixCard({ live: { points } }), null), {
    kind: "hills",
    values: [2, 0, 4],
    max: 4,
    limit: null,
    gaps: "fall",
  });
});

const alertData = (
  threshold: number,
  values: (number | null)[],
  {
    aggregation = "p95",
    windowMinutes = 60,
  }: { aggregation?: string; windowMinutes?: number } = {},
) =>
  ({
    kind: "alert",
    threshold,
    windowMinutes,
    chart: {
      form: { measures: [{ aggregation }] },
      result: { bucket: "hour", series: [{ values }] },
    },
  }) as CardEvidenceData;

test("an alert draws its metric with the limit, on the side of its rule", () => {
  assert.deepEqual(cardPicture(alert("above"), alertData(9, [null, 1, null, 12, null])), {
    kind: "hills",
    // The times before the first reading and after the last one are left out.
    values: [1, null, 12],
    max: 12,
    limit: { value: 9, side: "above" },
    gaps: "fall",
  });
  const picture = cardPicture(alert("below"), alertData(9, [1, null, 3]));
  assert.deepEqual(picture?.kind === "hills" && [picture.max > 9, picture.limit, picture.gaps], [
    true,
    { value: 9, side: "below" },
    "stop",
  ]);
});

test("a rate never falls to zero where it has no reading, and one at zero is a reading", () => {
  const gaps = (measure: string, values: (number | null)[]) => {
    const picture = cardPicture(alert("above", measure), alertData(0.1, values));
    return picture?.kind === "hills" ? picture.gaps : picture?.kind;
  };
  assert.equal(gaps("error_rate", [0.2, null, 0.4]), "stop");
  assert.equal(gaps("scorer_average", [2, null, 4]), "stop");
  assert.equal(gaps("latency", [0.2, null, 0.4]), "fall");
  assert.equal(gaps("error_rate", [0, 0]), "stop");
  assert.equal(gaps("latency", [0, 0]), "plain");
});

test("one reading is a reading, not an empty plain", () => {
  const picture = cardPicture(alert("above"), alertData(9, [null, null, 20, null]));
  assert.deepEqual(picture?.kind === "hills" && [picture.values, picture.max], [[20], 20]);
  const rate = cardPicture(alert("below", "scorer_pass_rate", 0.9), alertData(0.9, [null, 0.2]));
  assert.deepEqual(rate?.kind === "hills" && [rate.values, rate.gaps], [[0.2], "stop"]);
});

const DAY = 86_400_000;
const TO = Date.parse("2026-12-08T00:00:00Z");
const count = { measures: [{ measure: "trace_count", aggregation: "count" }], dimensions: [] };
const chartCard = (query: unknown, chart = "line") =>
  card({ visual: [{ type: "widget", definition: { title: "Traces", chart, query } }] as never });
const chartData = (rows: (string | number)[][]) =>
  ({
    kind: "chart",
    range: { from: "2026-12-01", to: "2026-12-07" },
    widget: { title: "Traces", chart: "line", query: { kind: "sql", form: count } },
    result: {
      kind: "sql",
      columns: [
        { name: "time", type: "timestamp" },
        { name: "value", type: "integer" },
      ],
      rows,
      truncated: false,
    },
  }) as unknown as CardEvidenceData;

test("a chart of one measure is drawn, and an empty one is a plain", () => {
  const one = chartCard({ kind: "sql", form: count });
  const at = (days: number) => new Date(TO - days * DAY).toISOString();
  const picture = cardPicture(
    one,
    chartData([
      [at(3), 4],
      [at(1), 9],
    ]),
  );
  assert.ok(picture?.kind === "hills");
  assert.deepEqual([picture.max, picture.limit, picture.gaps], [9, null, "fall"]);
  assert.deepEqual(picture.values.filter(Boolean), [4, 9]);
  assert.deepEqual(cardPicture(one, chartData([])), { kind: "plain", limit: null });
});

test("a chart that one line cannot say has no picture, before its read and after it", () => {
  const grouped = { ...count, dimensions: ["model"] };
  for (const query of [
    { kind: "metric", ...grouped },
    { kind: "sql", text: "select 1", form: grouped },
    { kind: "sql", text: "select 1" },
  ]) {
    assert.equal(cardPicture(chartCard(query), null), null);
    assert.equal(cardPicture(chartCard(query), chartData([])), null);
  }
});

test("a count of 5 minutes has no limit on the hours of its picture, as on the chart", () => {
  const picture = (values: (number | null)[], windowMinutes: number) =>
    cardPicture(
      alert("above", "trace_count", 20),
      alertData(20, values, { aggregation: "count", windowMinutes }),
    );
  const hills = { kind: "hills", values: [90, 120], gaps: "fall" as const };
  assert.deepEqual(picture([90, 120], 5), { ...hills, max: 120, limit: null, sea: true });
  assert.deepEqual(picture([90, 120], 60), {
    ...hills,
    max: 120,
    limit: { value: 20, side: "above" },
  });
  assert.deepEqual(picture([0, 0], 5), { kind: "plain", limit: null });
});

test("a part of an hour is not under a limit from below, as on the chart", () => {
  const data = alertData(60, [10, 120, 120, 10], { aggregation: "count" });
  assert.ok(data.kind === "alert" && data.chart);
  data.chart.result.buckets = [9, 10, 11, 12].map(
    (hour) => `2026-12-30T${String(hour).padStart(2, "0")}:00:00.000Z`,
  );
  const window = { since: "2026-12-30T09:05:00.000Z", until: "2026-12-30T12:05:00.000Z" };
  Object.assign(data.chart, window);
  const values = (operator: string) => {
    const picture = cardPicture(alert(operator, "trace_count", 60), {
      ...data,
      below: operator === "below",
    });
    return picture?.kind === "hills" && picture.values;
  };
  assert.deepEqual(values("below"), [120, 120]);
  assert.deepEqual(values("above"), [10, 120, 120, 10]);
});

test("an alert with no reading keeps its limit: a rate at its height from 0% to 100%", () => {
  const limit = (measure: string, data: CardEvidenceData | null) => {
    const picture = cardPicture(alert("below", measure, 0.9), data);
    return picture?.kind === "plain" ? picture.limit : picture?.kind;
  };
  assert.equal(limit("scorer_pass_rate", alertData(0.9, [null, null])), 0.9);
  // The read failed: the card itself holds the rule.
  assert.equal(limit("scorer_pass_rate", null), 0.9);
  // Any other metric has no scale without a reading: the line is only there.
  const other = limit("latency", alertData(9_000, []));
  assert.ok(typeof other === "number" && other > 0 && other < 1);
});

test("a run draws its steps, not itself, and marks what failed or else what was slowest", () => {
  const run = (steps: object[], slowest: object) =>
    ({ kind: "run", steps, slowest }) as unknown as CardEvidenceData;
  const one = card({ visual: [{ type: "traces", traceIds: ["t"] }] });
  const whole = step({ name: "agent", depth: 0, durationMs: 100, durationRatio: 1 });
  const slow = step({ name: "pay", durationMs: 60, offsetRatio: 0.25, durationRatio: 0.5 });
  const slowest = { name: "pay", durationMs: 60 };
  const marks = (data: CardEvidenceData) => {
    const picture = cardPicture(one, data);
    assert.equal(picture?.kind, "tunnel");
    return picture.kind === "tunnel" ? picture.steps : [];
  };
  assert.deepEqual(marks(run([whole, step({}), slow], slowest)), [
    { from: 0, to: 0.1, marked: false },
    { from: 0.25, to: 0.75, marked: true },
  ]);
  assert.deepEqual(
    marks(run([whole, step({ failed: true }), slow], slowest)).map(({ marked }) => marked),
    [true, false],
  );
  assert.equal(marks(run([whole], slowest)).length, 1);
  // With two roots, neither is the whole run.
  const second = step({
    name: "pay",
    depth: 0,
    failed: true,
    offsetRatio: 0.2,
    durationRatio: 0.8,
  });
  assert.deepEqual(
    marks(run([{ ...whole, durationRatio: 0.2 }, step({}), second], slowest)).map((s) => s.marked),
    [false, false, true],
  );
});

test("an eval counts the cases with a result, and a failed read is a plain", () => {
  const one = card({ visual: [{ type: "eval", evalId: "e" }] });
  const data = (counts: object) => ({ kind: "eval", counts }) as CardEvidenceData;
  assert.deepEqual(cardPicture(one, data({ pass: 1, fail: 1, invalid: 3, open: 0 })), {
    kind: "ring",
    passed: 1,
    fixed: 0,
    cases: ["pass", "fail"],
  });
  assert.deepEqual(cardPicture(one, data({ pass: 0, fail: 0, invalid: 3, open: 0 })), {
    kind: "plain",
    limit: null,
  });
  assert.deepEqual(cardPicture(one, null), { kind: "plain", limit: null });
  assert.equal(cardPicture(card({ why: "Because" }), null), null);
});

type Cells = NonNullable<NonNullable<NeedsYouCard["fix"]>["eval"]>["cells"];

test("the moon of a case: a cell that regressed is first in the cells and after the passes in the ring", () => {
  const states = ["regressed", "fixed", "fixed", "pass", "pass", "fail", "invalid"] as const;
  const cells: Cells = states.map((state, index) => ({ name: `case ${index}`, state }));
  const result = { after: 4, total: 7, fixed: 2, cells };
  assert.deepEqual(
    cells.map((_, index) => moonOfCase(result, index)),
    [4, 0, 1, 2, 3, 5, 6],
  );
  const ring = ringOf({ passed: 4, total: 7, fixed: 2 });
  const shown = { regressed: "fail", fixed: "fixed", pass: "pass", fail: "fail", invalid: "fail" };
  cells.forEach(({ state }, index) => {
    assert.equal(ring?.cases[moonOfCase(result, index) ?? -1], shown[state]);
  });
});

test("the moon of a case: none for a case that the card does not have, or with no moon of its own", () => {
  const cells: Cells = [
    { name: "a", state: "fixed" },
    { name: "b", state: "pass" },
  ];
  // The card has the first cells only: the moons are those of all the cases.
  assert.equal(moonOfCase({ after: 100, total: 110, fixed: 30, cells }, 1), 30);
  assert.equal(moonOfCase({ after: 100, total: 110, fixed: 30, cells }, 2), null);
  assert.equal(moonOfCase({ after: 100, total: 110, fixed: 30, cells }, -1), null);
  assert.equal(moonOfCase({ after: 100, total: 121, fixed: 30, cells }, 1), null);
  assert.equal(moonOfCase({ after: 1, total: 2, fixed: null, cells: [] }, 0), null);
});
